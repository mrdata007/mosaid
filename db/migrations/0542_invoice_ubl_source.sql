-- 0543 provides the frozen tax evidence. The JSON lookup also supports the earlier schema.
-- Snapshot read for the local UBL export. Access and all document values come from the native invoice.
CREATE FUNCTION app.ubl_has_holdback(p_invoice uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE
  expected_ras bigint;
  other_kind boolean;
BEGIN
  PERFORM app.require_permission('sales.view');
  SELECT sum(h.amount_centimes) FILTER (WHERE h.kind='retenue_source'), bool_or(h.kind<>'retenue_source')
    INTO expected_ras,other_kind FROM public.invoice_holdbacks h
    WHERE h.company_id=app.current_company_id() AND h.invoice_id=p_invoice;
  IF other_kind THEN RETURN true; END IF;
  IF expected_ras IS NULL THEN RETURN false; END IF;
  IF to_regclass('public.ledger_vat_withholdings') IS NULL THEN RETURN true; END IF;
  -- A contractual retention alone never proves payment of the tax. Reconcile the native certificates.
  RETURN expected_ras IS DISTINCT FROM (SELECT sum(w.amount_centimes) FROM public.ledger_vat_withholdings w
    WHERE w.company_id=app.current_company_id() AND w.invoice_id=p_invoice AND w.cancelled_on IS NULL);
END $$;
ALTER FUNCTION app.ubl_has_holdback(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.ubl_has_holdback(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ubl_has_holdback(uuid) TO app_user;

-- The native ledger RLS policy controls access to certificates. Check the visible row count
-- against the complete tenant-scoped set so a restricted export cannot overstate the payable.
CREATE FUNCTION app.ubl_ras_complete(p_invoice uuid,p_visible integer) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM app.require_permission('sales.view');
  IF to_regclass('public.ledger_vat_withholdings') IS NULL THEN RETURN p_visible=0; END IF;
  RETURN (SELECT count(*)=p_visible FROM public.ledger_vat_withholdings w
    WHERE w.company_id=app.current_company_id() AND w.invoice_id=p_invoice AND w.cancelled_on IS NULL);
END $$;

CREATE FUNCTION app.ubl_ras_certificates(p_invoice uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE certificates jsonb;
BEGIN
  PERFORM app.require_permission('sales.view');
  IF to_regclass('public.ledger_vat_withholdings') IS NULL THEN RETURN '[]'::jsonb; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('certificateReference',w.certificate_ref,
    'withheldOn',w.withheld_on,'amountCentimes',w.amount_centimes) ORDER BY w.withheld_on,w.id),'[]'::jsonb)
    INTO certificates FROM public.ledger_vat_withholdings w
    WHERE w.company_id=app.current_company_id() AND w.invoice_id=p_invoice AND w.cancelled_on IS NULL;
  IF NOT app.ubl_ras_complete(p_invoice,jsonb_array_length(certificates)) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  RETURN certificates;
END $$;
ALTER FUNCTION app.ubl_ras_complete(uuid,integer) OWNER TO app_owner;
ALTER FUNCTION app.ubl_ras_certificates(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.ubl_ras_complete(uuid,integer),app.ubl_ras_certificates(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ubl_ras_complete(uuid,integer),app.ubl_ras_certificates(uuid) TO app_user;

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
        'vatExemptionNote',CASE WHEN l.vat_rate_bp=0 THEN coalesce(to_jsonb(l)->>'vat_exemption_reference',l.vat_exemption_note) END) ORDER BY l.position)
        FROM public.invoice_lines l LEFT JOIN public.units u ON u.company_id=l.company_id AND u.id=l.unit_id
        WHERE l.company_id=i.company_id AND l.invoice_id=i.id),'[]'),
      'vatTotals',coalesce((SELECT jsonb_agg(jsonb_build_object('vatRateBp',t.vat_rate_bp,'htCentimes',t.ht_centimes,'vatCentimes',t.vat_centimes) ORDER BY t.vat_rate_bp)
        FROM public.invoice_vat_totals t WHERE t.invoice_id=i.id),'[]'),
      'hasUnmappedHoldback',app.ubl_has_holdback(i.id),'rasWithholdings',app.ubl_ras_certificates(i.id))
    FROM public.invoices i LEFT JOIN public.invoices original ON original.company_id=i.company_id AND original.id=i.corrects_invoice_id
    WHERE i.company_id=app.current_company_id() AND i.id=p_id
  );
END $$;
ALTER FUNCTION app.invoice_ubl_source(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.invoice_ubl_source(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoice_ubl_source(uuid) TO app_user;

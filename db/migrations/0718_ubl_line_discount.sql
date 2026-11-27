-- 0718 W3-A1 review S1 (Fable, PR #68): the UBL e-invoice of a discounted line stays arithmetically honest.
--
-- After 0716-0717 a discounted invoice line stores HT = round(qty x list x (1 - r)) while its unit price is the
-- net round(list x (1 - r)): qty x unit price no longer gives the line amount (4 x 3,95 = 15,80, line 15,79).
-- The UBL renderer already supports a line allowance (api/src/einvoice/ubl.ts validateLineDiscount: it checks
-- round(qty x gross price) - allowance = line HT). This reader now feeds it.
--
-- Restated: app.invoice_ubl_source. Its effective body is the 0324 restatement (db/src/migrate.ts applies 0542
-- before 0324, so 0324:771 is the latest; it adds vatOutOfScope to 0542:52). Body identical except two line keys:
--   lineDiscount   HT-mode document (prices_include_vat false), line with discount_bp > 0 and a list price > 0:
--                  {grossUnitPriceCentimes: list price, amountCentimes: round(qty x list) - line HT}, only when that
--                  allowance is > 0 (else none: the stored unit price is printed as before).
--   netUnitPriceHt TTC-mode document (lead decision: no allowance there): the HT unit price in dirhams with 4
--                  decimals = round(line HT / qty, 4), so qty x price = the line HT within the price's rounding.
--                  Every line of a TTC document (its stored unit price is TTC, so PriceAmount was not an HT price).
-- Old lines (discount_bp NULL) of HT documents read exactly as before.
CREATE OR REPLACE FUNCTION app.invoice_ubl_source(p_id uuid) RETURNS jsonb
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
        'ttcCentimes',l.ttc_centimes,'vatOutOfScope',l.vat_out_of_scope,'vatExemptionCode','CGI-' || (to_jsonb(l)->>'vat_exemption_article'),
        'vatExemptionNote',CASE WHEN l.vat_rate_bp=0 THEN coalesce(to_jsonb(l)->>'vat_exemption_reference',l.vat_exemption_note) END,
        -- 0718: the line allowance of a discounted HT line, the HT unit price of a TTC document's line
        'lineDiscount',CASE WHEN NOT i.prices_include_vat AND coalesce(l.discount_bp,0)>0 AND l.list_price_centimes>0
                             AND round(l.qty*l.list_price_centimes)::bigint-l.ht_centimes>0
                            THEN jsonb_build_object('grossUnitPriceCentimes',l.list_price_centimes,
                                                    'amountCentimes',round(l.qty*l.list_price_centimes)::bigint-l.ht_centimes) END,
        'netUnitPriceHt',CASE WHEN i.prices_include_vat THEN round(l.ht_centimes::numeric/100/l.qty,4)::text END) ORDER BY l.position)
        FROM public.invoice_lines l LEFT JOIN public.units u ON u.company_id=l.company_id AND u.id=l.unit_id
        WHERE l.company_id=i.company_id AND l.invoice_id=i.id),'[]'),
      'vatTotals',coalesce((SELECT jsonb_agg(jsonb_build_object('vatRateBp',t.vat_rate_bp,'htCentimes',t.ht_centimes,'vatCentimes',t.vat_centimes) ORDER BY t.vat_rate_bp)
        FROM public.invoice_vat_totals t WHERE t.invoice_id=i.id),'[]'),
      'hasUnmappedHoldback',app.ubl_has_holdback(i.id),'rasWithholdings',app.ubl_ras_certificates(i.id))
    FROM public.invoices i LEFT JOIN public.invoices original ON original.company_id=i.company_id AND original.id=i.corrects_invoice_id
    WHERE i.company_id=app.current_company_id() AND i.id=p_id
  );
END $$;

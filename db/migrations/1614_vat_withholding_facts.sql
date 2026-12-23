-- 1614 VAT withheld at the source on services and works (CGI art. 117-IV, 117-V, 247-XXXXVI): the facts the rule reads
--      (REVIEW STOP: money).
--
-- 1. The turnover of the last closed year is optional. Without it a private company counts as below the threshold:
--    nothing is withheld, the evidence keeps "turnover_unknown". A buyer recorded as a large company counts as above it.
-- 2. A supplier recorded as a person (is_company = false) is an individual supplier while no kind was chosen for him; the
--    company itself when its legal form is a sole trader's. One function builds these terms, app._cgi_party_terms.
-- 3. The nature of a supplier bill is proposed from the supplier's last confirmed bill, can be sent with the draft
--    (same transaction), and can be corrected after the confirmation while nothing recorded relies on it. A bill the
--    Checker approved needs text.check as well.
-- 4. app.withholding_advice: what a payment would withhold, calculated by the function the payment itself uses.
--    With the books on, a supplier payment that is not reduced says so in its evidence (without_withholding); what was
--    due stays in ras_due_bp. A customer's payment is recorded as received: withholding is his duty.
-- 5. app.supplier_withholding, app.company_fiscal_get: the facts the supplier page and the company page show.
--
-- Settlements already recorded keep their stored evidence: nothing is recomputed.
-- Restated from: _cgi_ras_rate 0327, _cgi_settlement 1613, tg_cgi_allocation 1050, set_cgi_operation 0328,
-- save_bill_draft 1608. Same signatures, owners, grants, volatility and search_path unless said here.
-- Guarded on 0332 as in 1050 and 1613, for the upgrade tests that apply the later migrations first.
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0332') THEN RETURN; END IF;
  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app._cgi_ras_rate(p_terms jsonb,p_total bigint,p_service bigint,p_arf boolean) RETURNS integer
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE buyer text:=p_terms->>'buyer_kind'; seller text:=p_terms->>'seller_kind';
  pay_day date:=(p_terms->>'paid_on')::date; turnover bigint:=(p_terms->>'turnover_centimes')::bigint;
  small boolean; threshold bigint; rate integer:=0;
BEGIN
  small := p_total<=500000 AND p_service<=5000000;
  threshold := CASE WHEN pay_day>=DATE '2028-01-01' THEN 20000000000 WHEN pay_day>=DATE '2027-01-01' THEN 35000000000
                    WHEN pay_day>=DATE '2026-07-01' THEN 50000000000 END;
  IF p_terms->>'operation'='EQUIPMENT_WORKS' AND NOT p_arf AND buyer<>'OTHER' AND seller<>'OTHER'
     AND NOT (buyer='PUBLIC_ENTITY' AND coalesce((p_terms->>'public_procurement')::boolean,true)) THEN
    rate := 10000;
  ELSIF p_terms->>'operation'='LISTED_SERVICE' AND NOT small AND seller<>'OTHER' AND buyer<>'OTHER' THEN
    IF buyer='PUBLIC_ENTITY' THEN rate:=7500;
    ELSIF seller='INDIVIDUAL_SUPPLIER' OR (threshold IS NOT NULL AND (buyer IN ('CREDIT_INSTITUTION','INSURER') OR turnover>=threshold
      OR (buyer='LARGE_CORP_ASSUJETTI' AND turnover IS NULL))) THEN
      rate:=CASE WHEN p_arf THEN 7500 ELSE 10000 END;
    ELSIF threshold IS NOT NULL AND buyer='PRIVATE_ASSUJETTI' AND turnover IS NULL THEN
      -- Without the last closed turnover the rate is unknown: nothing is withheld, null as evidence.
      RETURN NULL;
    END IF;
  END IF;
  RETURN rate;
END $$;

CREATE OR REPLACE FUNCTION app._cgi_settlement(p_lines jsonb,p_terms jsonb,p_history jsonb,p_gross bigint)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,app AS $$
DECLARE
  weights bigint[]; taxes bigint[]; total bigint; eligible bigint := p_gross;
  previously bigint := coalesce((p_history->>'previous')::bigint,0);
  purchase boolean := p_terms->>'direction'='out';
  cash boolean := p_terms->>'method'='cash';
  pay_day date := (p_terms->>'paid_on')::date;
  arf boolean; documented boolean := nullif(btrim(p_terms->>'exception_reference'),'') IS NOT NULL;
  exception text := p_terms->>'cash_exception'; op text := p_terms->>'operation';
  service bigint := coalesce((p_history->>'service_month')::bigint,0); cash_counted boolean;
  before_gross bigint[]; after_gross bigint[]; allowed_gross bigint[]; i integer;
  old_vat bigint; new_vat bigint; allowed_vat bigint; portion bigint; vat bigint; denied bigint;
  settled_vat bigint := 0; recovered bigint := 0; cash_lost bigint := 0; excluded bigint := 0; non_deductible bigint := 0;
  permanent boolean; line_reintegration bigint; rate integer := 0; prior_basis bigint; ras bigint;
  shares jsonb := '[]'; errors text[] := '{}'; l jsonb;
  -- The ledger switch gates both rules. Off: Art. 193 is a warning and RAS is evidence only
  -- (nothing withheld unless the user declares a withholding, so net = paid).
  ras_required boolean := coalesce((p_terms->>'enforce_ras')::boolean,true); art_193 boolean := false; ras_due_bp integer;
BEGIN
  SELECT array_agg((x->>'gross')::bigint ORDER BY n),array_agg((x->>'vat')::bigint ORDER BY n),sum((x->>'gross')::bigint)
  INTO weights,taxes,total FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS a(x,n);
  IF total IS NULL OR p_gross IS NULL OR p_gross<=0 OR previously<0 OR previously+p_gross>total THEN
    RAISE EXCEPTION 'over_allocated';
  END IF;
  SELECT c.status='valid' INTO arf FROM app.supplier_tax_certificate((p_terms->>'arf_issued_on')::date,pay_day) c;
  art_193 := app._cgi_art193(p_terms->>'method',coalesce((p_terms->>'document_total')::bigint,total),p_terms);
  IF coalesce((p_terms->>'enforce_art_193')::boolean,true) AND art_193 THEN
    errors := array_append(errors,'seller_cash_art_193');
  END IF;
  cash_counted := cash AND purchase AND NOT (documented AND (coalesce(exception='RAW_AGRI',false) OR
    (coalesce(exception='DEPOT_BANCAIRE_JUSTIFIE',false) AND pay_day>=DATE '2027-01-01')));
  IF cash_counted THEN
    eligible := app._cgi_cash_eligible(p_gross,p_history);
  END IF;
  IF op='LISTED_SERVICE' AND NOT coalesce((p_history->>'service_registered')::boolean,false) THEN service:=service+coalesce((p_terms->>'document_total')::bigint,total); END IF;
  ras_due_bp:=app._cgi_ras_rate(p_terms,coalesce((p_terms->>'document_total')::bigint,total),service,arf);
  rate:=coalesce(ras_due_bp,0);
  IF NOT ras_required THEN rate := 0; END IF;
  IF cardinality(errors)>0 THEN RETURN jsonb_build_object('status','BLOCKED','errors',errors); END IF;

  before_gross := app._cgi_apportion(previously,weights);
  after_gross := app._cgi_apportion(previously+p_gross,weights);
  allowed_gross := app._cgi_apportion(previously+eligible,weights);
  FOR i IN 1..cardinality(weights) LOOP
    l := p_lines->(i-1);
    IF taxes[i] IS NULL OR taxes[i]<0 OR taxes[i]>weights[i] THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    old_vat := coalesce(round(taxes[i]::numeric*before_gross[i]/nullif(weights[i],0)),0);
    new_vat := coalesce(round(taxes[i]::numeric*after_gross[i]/nullif(weights[i],0)),0);
    allowed_vat := coalesce(round(taxes[i]::numeric*allowed_gross[i]/nullif(weights[i],0)),0);
    portion:=after_gross[i]-before_gross[i]; vat:=new_vat-old_vat;
    denied:=new_vat-allowed_vat; permanent:=coalesce((l->>'excluded')::boolean,false);
    line_reintegration:=CASE WHEN purchase THEN after_gross[i]-allowed_gross[i]-denied ELSE 0 END;
    settled_vat:=settled_vat+vat; non_deductible:=non_deductible+line_reintegration;
    IF purchase AND permanent THEN excluded:=excluded+vat;
    ELSIF purchase THEN cash_lost:=cash_lost+denied; recovered:=recovered+vat-denied; END IF;
    shares:=shares||jsonb_build_array(jsonb_build_object('id',l->'id','rate_bp',l->'rate_bp','assets',coalesce(l->'assets','false'),
      'ht',portion-vat,'vat',vat,'recovered',CASE WHEN purchase AND NOT permanent THEN vat-denied ELSE 0 END,
      'excluded',CASE WHEN purchase AND permanent THEN vat ELSE 0 END,'lost',CASE WHEN purchase AND NOT permanent THEN denied ELSE 0 END,
      'reintegration_ht',line_reintegration));
  END LOOP;
  prior_basis:=coalesce((p_history->'ras_bases'->>(rate::text))::bigint,0);
  ras:=round((prior_basis+settled_vat)::numeric*rate/10000)-round(prior_basis::numeric*rate/10000);
  RETURN jsonb_build_object('status','ACCEPTED','gross',p_gross,'net',p_gross-ras,'eligible',eligible,'vat',settled_vat,
    'recovered',recovered,'lost',cash_lost,'excluded',excluded,'reintegration_ht',non_deductible,'ras',ras,'ras_bp',rate,
    'arf_valid',arf,'cash_counted',cash_counted,'service_registered',op='LISTED_SERVICE','lines',shares,
    'art_193_warning',art_193,'ras_required',ras_required,'ras_due_bp',ras_due_bp,'service_basis',service,
    'turnover_unknown',ras_due_bp IS NULL);
END $$;

-- Who buys, who sells, and the certificate that counts that day. Read by the payment and by the advice.
CREATE FUNCTION app._cgi_party_terms(p_company uuid,p_direction text,p_partner uuid,p_day date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  SELECT CASE WHEN p_direction='out' THEN (
    SELECT jsonb_build_object(
        'seller_kind',CASE WHEN s.cgi_kind='PRIVATE_ASSUJETTI' AND NOT s.is_company THEN 'INDIVIDUAL_SUPPLIER' ELSE s.cgi_kind END,
        'buyer_kind',co.cgi_kind,'public_procurement',co.cgi_public_procurement,'turnover_centimes',co.cgi_turnover_centimes,
        'arf_issued_on',app._cgi_arf_as_of(p_company,s.id,s.tax_certificate_date,p_day))
      FROM public.suppliers s WHERE s.company_id=p_company AND s.id=p_partner
  ) ELSE (
    SELECT jsonb_build_object(
        'seller_kind',CASE WHEN co.cgi_kind='PRIVATE_ASSUJETTI' AND EXISTS (
            SELECT 1 FROM public.company_legal_details d WHERE d.company_id=p_company
               AND d.legal_form IN ('Entreprise individuelle','Auto-entrepreneur')) THEN 'INDIVIDUAL_SUPPLIER' ELSE co.cgi_kind END,
        'buyer_kind',c.cgi_kind,'public_procurement',c.cgi_public_procurement,'turnover_centimes',c.cgi_turnover_centimes,
        'arf_issued_on',app._cgi_arf_as_of(p_company,NULL,co.tax_certificate_date,p_day))
      FROM public.customers c WHERE c.company_id=p_company AND c.id=p_partner
  ) END FROM public.companies co WHERE co.id=p_company
$$;

CREATE OR REPLACE FUNCTION app.tg_cgi_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,app,public AS $$
DECLARE
  p public.payments; inv public.invoices; bill public.supplier_invoices;
  terms jsonb; result jsonb; lines jsonb; credit jsonb;
  evidence jsonb:=coalesce(NEW.fiscal_evidence,'{}'); gross bigint; total bigint; tax bigint; issued date; op text;
  doc uuid:=coalesce(NEW.invoice_id,NEW.supplier_invoice_id); is_invoice boolean; cited text; live boolean;
  slot bigint; v_rel_day date; paid_whole boolean;
BEGIN
  SELECT * INTO STRICT p FROM public.payments WHERE company_id=NEW.company_id AND id=NEW.payment_id;
  PERFORM app._json_keys(evidence,ARRAY['gross_centimes','certificate_ref','cash_exception','exception_reference','between_traders','without_withholding']);
  paid_whole:=coalesce(app._j_bool(evidence,'without_withholding'),false);
  IF p.direction='out' THEN
    SELECT * INTO STRICT bill FROM public.supplier_invoices WHERE company_id=p.company_id AND id=doc FOR UPDATE;
    issued:=bill.invoice_date; total:=bill.total_centimes; tax:=coalesce(bill.vat_centimes,0); op:=bill.cgi_operation; is_invoice:=bill.kind='invoice';
  ELSE
    SELECT * INTO STRICT inv FROM public.invoices WHERE company_id=p.company_id AND id=doc FOR UPDATE;
    issued:=inv.invoice_date; total:=inv.ttc_centimes; tax:=inv.vat_centimes; op:=inv.cgi_operation; is_invoice:=inv.kind='invoice';
  END IF;
  IF NOT is_invoice OR p.paid_on<DATE '2026-01-01' THEN
    IF evidence<>'{}' THEN RAISE EXCEPTION 'invalid_event'; END IF;
    NEW.fiscal_evidence:=NULL; RETURN NEW;
  END IF;
  -- Mosaid can apply a dated advance to a later invoice. The cash cap and ARF use the
  -- original value date; fiscal journal lines on the invoice start at its issue date
  -- (or the release day if this allocation reuses released capacity, 1050 #188).
  PERFORM app._cgi_lock_document_months(p.company_id,coalesce(p.supplier_id,p.customer_id),p.direction,p.paid_on,ARRAY[doc]);
  SELECT coalesce(s.live,false) INTO live FROM public.ledger_settings s WHERE s.company_id=p.company_id FOR SHARE;
  PERFORM 1 FROM public.companies WHERE id=p.company_id FOR SHARE;
  -- The rows the terms are read from are locked first.
  IF p.direction='out' THEN
    PERFORM 1 FROM public.suppliers WHERE company_id=p.company_id AND id=p.supplier_id FOR SHARE;
  ELSE
    PERFORM 1 FROM public.customers WHERE company_id=p.company_id AND id=p.customer_id FOR SHARE;
  END IF;
  terms:=app._cgi_party_terms(p.company_id,p.direction,coalesce(p.supplier_id,p.customer_id),p.paid_on);
  lines:=app._cgi_document_lines(p.company_id,p.direction,doc,total,tax);
  IF (SELECT sum((l->>'gross')::bigint) FROM jsonb_array_elements(lines) l)<>total OR
     (SELECT sum((l->>'vat')::bigint) FROM jsonb_array_elements(lines) l)<>tax THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF evidence->>'cash_exception' IS NOT NULL AND evidence->>'cash_exception' NOT IN ('RAW_AGRI','RETURNED_CHECK','DEPOT_BANCAIRE_JUSTIFIE') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  gross:=coalesce((evidence->>'gross_centimes')::bigint,NEW.amount_centimes);
  -- Only a supplier payment that withholds nothing can say it was paid whole.
  IF evidence ? 'without_withholding' AND NOT (paid_whole AND p.direction='out' AND gross=NEW.amount_centimes) THEN RAISE EXCEPTION 'invalid_event'; END IF;
  -- Ledger off, a customer's payment or a bill knowingly paid whole: RAS is evidence only. Nothing is required and
  -- net = paid, unless the user declares a withholding (gross above the cash paid), which is then checked as usual.
  terms:=terms||jsonb_build_object('document_total',total,'operation',op,'direction',p.direction,'method',p.method,'paid_on',p.paid_on,
    'cash_exception',evidence->'cash_exception','exception_reference',evidence->'exception_reference','between_traders',evidence->'between_traders',
    'enforce_art_193',coalesce(live,false),'enforce_ras',(coalesce(live,false) AND p.direction='out' AND NOT paid_whole) OR gross<>NEW.amount_centimes);
  IF gross>app._document_open(p.direction,doc) THEN RAISE EXCEPTION 'over_allocated'; END IF;
  slot:=nextval('app.cgi_cash_order');
  credit:=app._cgi_credit_lines(p.company_id,p.direction,doc,lines);
  result:=app._cgi_replay(p,doc,slot,NEW.id,terms,lines,credit,gross);
  IF result->>'status'='BLOCKED' THEN RAISE EXCEPTION '%',result->'errors'->>0; END IF;
  -- A withholding the person declares needs a known rate: the turnover is asked for then, and only then.
  IF gross<>NEW.amount_centimes AND (result->>'turnover_unknown')::boolean THEN RAISE EXCEPTION 'last_closed_turnover_ht_required'; END IF;
  cited:=nullif(btrim(evidence->>'certificate_ref'),'');
  v_rel_day:=app._alloc_hold_day(NEW.company_id,NEW.id,NEW.payment_id,NEW.invoice_id,NEW.supplier_invoice_id,coalesce(NEW.created_at,now()));
  NEW.fiscal_evidence:=result||jsonb_build_object('terms',terms,'document_total',total,'certificate_ref',cited,
    'source_lines',lines,'credit_lines',credit,'slot',slot,
    'applied_on',greatest(issued,p.paid_on,v_rel_day),
    -- 0318 owns the rounded per-rate shares of a previously filed payment stream.
    -- An ordinary transfer against it has no statutory adjustment to substitute.
    'preserve_filed_split',p.direction='out' AND p.method<>'cash' AND (result->>'ras')::bigint=0
      AND (result->>'excluded')::bigint=0 AND EXISTS (SELECT 1 FROM public.payment_allocations earlier
        WHERE earlier.company_id=p.company_id AND earlier.supplier_invoice_id=doc AND earlier.fiscal_evidence IS NULL))
    ||CASE WHEN paid_whole THEN '{"without_withholding":true}'::jsonb ELSE '{}'::jsonb END;
  RETURN NEW;
END $$;

-- What a payment of p_gross (all that is owed by default) would withhold on this document; null when nothing is withheld.
-- p_payment: the advance to be applied; its own day counts then.
CREATE FUNCTION app.withholding_advice(p_direction text,p_doc uuid,p_day date,p_gross bigint,p_payment uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE company uuid:=app.current_company_id(); p public.payments; total bigint; tax bigint; op text; partner uuid;
  remaining bigint; gross bigint; terms jsonb; lines jsonb; r jsonb;
BEGIN
  IF p_direction='out' THEN
    PERFORM app.require_permission('supplier_payments.record');
    SELECT b.total_centimes,coalesce(b.vat_centimes,0),b.cgi_operation,b.supplier_id INTO total,tax,op,partner
      FROM public.supplier_invoices b WHERE b.company_id=company AND b.id=p_doc AND b.kind='invoice' AND b.status='confirmed';
  ELSIF p_direction='in' THEN
    PERFORM app.require_permission('payments.record');
    SELECT i.ttc_centimes,i.vat_centimes,i.cgi_operation,i.customer_id INTO total,tax,op,partner
      FROM public.invoices i WHERE i.company_id=company AND i.id=p_doc AND i.kind='invoice' AND i.status='posted';
  ELSE RAISE EXCEPTION 'invalid_event'; END IF;
  IF partner IS NULL OR op='GOODS' OR tax=0 THEN RETURN NULL; END IF;
  IF p_payment IS NULL THEN
    p.id:=gen_random_uuid(); p.company_id:=company; p.direction:=p_direction; p.paid_on:=p_day; p.number:=2147483647;
    IF p_direction='out' THEN p.supplier_id:=partner; ELSE p.customer_id:=partner; END IF;
  ELSE
    SELECT * INTO p FROM public.payments x WHERE x.company_id=company AND x.id=p_payment AND x.direction=p_direction
       AND coalesce(x.supplier_id,x.customer_id)=partner;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  END IF;
  p.method:='transfer';
  IF p.paid_on IS NULL OR p.paid_on<DATE '2026-01-01' THEN RETURN NULL; END IF;
  remaining:=app._document_open(p_direction,p_doc); gross:=coalesce(p_gross,remaining);
  IF gross<=0 OR gross>remaining THEN RETURN NULL; END IF;
  terms:=app._cgi_party_terms(company,p_direction,partner,p.paid_on)||jsonb_build_object('document_total',total,'operation',op,
    'direction',p_direction,'method',p.method,'paid_on',p.paid_on,'enforce_art_193',false,'enforce_ras',true);
  lines:=app._cgi_document_lines(company,p_direction,p_doc,total,tax);
  r:=app._cgi_replay(p,p_doc,9223372036854775807,gen_random_uuid(),terms,lines,app._cgi_credit_lines(company,p_direction,p_doc,lines),gross);
  IF (r->>'ras')::bigint=0 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('grossCentimes',gross,'withheldCentimes',(r->>'ras')::bigint,'netCentimes',(r->>'net')::bigint,
    'reason',CASE WHEN op='EQUIPMENT_WORKS' THEN 'works' WHEN terms->>'buyer_kind'='PUBLIC_ENTITY' THEN 'service_public'
                  WHEN terms->>'seller_kind'='INDIVIDUAL_SUPPLIER' THEN 'service_person' ELSE 'service_large' END,
    'certificateValid',(r->>'arf_valid')::boolean,
    'required',p_direction='out' AND coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id=company),false));
END $$;
ALTER FUNCTION app.withholding_advice(text,uuid,date,bigint,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.withholding_advice(text,uuid,date,bigint,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.withholding_advice(text,uuid,date,bigint,uuid) TO app_user;

-- The part of the VAT to withhold from this supplier (basis points), for the kinds of bills he sent in the last 12 months.
CREATE FUNCTION app.supplier_withholding(p_supplier uuid,p_today date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE company uuid:=app.current_company_id(); terms jsonb; arf boolean; kinds text[];
BEGIN
  PERFORM app.require_permission('partners.view');
  SELECT array_agg(DISTINCT b.cgi_operation) INTO kinds FROM public.supplier_invoices b
   WHERE b.company_id=company AND b.supplier_id=p_supplier AND b.kind='invoice' AND b.status NOT IN ('rejected','cancelled')
     AND coalesce(b.invoice_date,p_today)>(p_today-interval '12 months')::date;
  terms:=app._cgi_party_terms(company,'out',p_supplier,p_today)||jsonb_build_object('paid_on',p_today);
  SELECT c.status='valid' INTO arf FROM app.supplier_tax_certificate((terms->>'arf_issued_on')::date,p_today) c;
  -- 10 000 DH: above the small services
  RETURN jsonb_build_object(
    'worksBp',CASE WHEN 'EQUIPMENT_WORKS'=ANY(kinds) THEN app._cgi_ras_rate(terms||'{"operation":"EQUIPMENT_WORKS"}',1000000,1000000,arf) ELSE 0 END,
    'servicesBp',CASE WHEN 'LISTED_SERVICE'=ANY(kinds) THEN coalesce(app._cgi_ras_rate(terms||'{"operation":"LISTED_SERVICE"}',1000000,1000000,arf),0) ELSE 0 END);
END $$;
ALTER FUNCTION app.supplier_withholding(uuid,date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.supplier_withholding(uuid,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.supplier_withholding(uuid,date) TO app_user;

CREATE FUNCTION app.company_fiscal_get() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
BEGIN
  PERFORM app.require_permission('company.edit');
  RETURN (SELECT jsonb_build_object('kind',c.cgi_kind,'publicProcurement',c.cgi_public_procurement,
      'turnoverCentimes',c.cgi_turnover_centimes,'arfIssuedOn',c.tax_certificate_date,
      'arfWasRecorded',c.tax_certificate_date IS NOT NULL OR app._cgi_arf_was_recorded(c.id,NULL))
    FROM public.companies c WHERE c.id=app.current_company_id());
END $$;
ALTER FUNCTION app.company_fiscal_get() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.company_fiscal_get() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_fiscal_get() TO app_user;

ALTER FUNCTION app._cgi_party_terms(uuid,text,uuid,date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_party_terms(uuid,text,uuid,date) FROM PUBLIC,app_user;

CREATE OR REPLACE FUNCTION app.set_cgi_operation(p_direction text,p_id uuid,p_operation app.cgi_operation)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE current_state text; company uuid:=app.current_company_id();
BEGIN
  IF p_operation IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF p_direction='in' THEN
    PERFORM app.require_permission('sales.manage');
    SELECT status INTO current_state FROM public.invoices WHERE company_id=company AND id=p_id AND kind='invoice' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF current_state<>'draft' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    UPDATE public.invoices SET cgi_operation=p_operation,text_rev=text_rev+1
      WHERE company_id=company AND id=p_id AND cgi_operation<>p_operation;
    IF FOUND THEN UPDATE public.text_checks SET status='superseded' WHERE company_id=company AND subject_type='invoice'
       AND subject_id=p_id AND status='waiting'; END IF;
  ELSIF p_direction='out' THEN
    PERFORM app.require_permission('purchases.manage');
    SELECT status INTO current_state FROM public.supplier_invoices WHERE company_id=company AND id=p_id AND kind='invoice' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF current_state NOT IN ('proposed','needs_check','confirmed') THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    -- A confirmed bill can still be corrected while nothing recorded relies on its nature: a payment or a credit note
    -- applied to it, or a cheque prepared for it.
    IF current_state='confirmed' AND (
         EXISTS (SELECT 1 FROM public.payment_allocations a WHERE a.company_id=company AND a.supplier_invoice_id=p_id AND a.released_at IS NULL)
      OR EXISTS (SELECT 1 FROM public.supplier_invoices n WHERE n.company_id=company AND n.corrects_id=p_id AND n.kind='credit_note' AND n.status='confirmed')
      OR EXISTS (SELECT 1 FROM app._instrument_reservations(p_id))
    ) THEN RAISE EXCEPTION 'document_linked'; END IF;
    -- The Checker approved this content: only someone with his right changes it. (Nothing reads the approval after the
    -- confirmation, except the pages, which then show that the content changed.)
    IF current_state='confirmed' AND EXISTS (SELECT 1 FROM public.text_checks k WHERE k.company_id=company
         AND k.subject_type='supplier_invoice' AND k.subject_id=p_id AND k.status='approved') THEN
      PERFORM app.require_permission('text.check');
    END IF;
    UPDATE public.supplier_invoices SET cgi_operation=p_operation WHERE company_id=company AND id=p_id;
  ELSE RAISE EXCEPTION 'invalid_event'; END IF;
END $$;

DROP TRIGGER supplier_invoices_immutable ON public.supplier_invoices;
CREATE TRIGGER supplier_invoices_immutable BEFORE UPDATE OR DELETE ON public.supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'proposed,needs_check', 'photo_path', 'cgi_operation');

-- A new draft, or a draft given another supplier, takes the nature of this supplier's last confirmed bill.
CREATE FUNCTION app.tg_cgi_propose_operation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
BEGIN
  IF NEW.kind<>'invoice' OR NEW.supplier_id IS NULL OR NEW.status NOT IN ('proposed','needs_check') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.supplier_id IS NOT DISTINCT FROM OLD.supplier_id THEN RETURN NEW; END IF;
  NEW.cgi_operation:=coalesce((SELECT b.cgi_operation FROM public.supplier_invoices b
    WHERE b.company_id=NEW.company_id AND b.supplier_id=NEW.supplier_id AND b.kind='invoice' AND b.status='confirmed'
    ORDER BY b.invoice_date DESC NULLS LAST,b.year DESC,b.number DESC LIMIT 1),'GOODS');
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_cgi_propose_operation() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_propose_operation() FROM PUBLIC;
CREATE TRIGGER cgi_propose_operation BEFORE INSERT OR UPDATE OF supplier_id ON public.supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_cgi_propose_operation();

-- bills.propose with the nature the person chose. app.set_cgi_operation checks the right (purchases.manage).
-- The same request again answers the same bill; the same id with another nature is refused.
CREATE FUNCTION app.propose_supplier_bill_with_source_once(p_event uuid,p_file_id uuid,p_kind app.payable_kind,p_header jsonb,p_lines jsonb,
  p_po_id uuid,p_item uuid,p_operation app.cgi_operation) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE company uuid:=app.current_company_id(); known boolean; bill uuid;
BEGIN
  -- app._event_begin's own lock: the same request sent twice at once waits for its first answer
  PERFORM pg_advisory_xact_lock(hashtextextended(company::text||':'||p_event::text,47));
  known:=EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id=company AND s.client_event_id=p_event);
  bill:=app.propose_supplier_bill_with_source_once(p_event,p_file_id,p_kind,p_header,p_lines,p_po_id,p_item);
  IF p_operation IS NOT NULL THEN
    IF NOT known THEN PERFORM app.set_cgi_operation('out',bill,p_operation);
    ELSIF NOT EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id=company AND s.id=bill AND s.cgi_operation=p_operation) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END IF;
  RETURN bill;
END $$;
ALTER FUNCTION app.propose_supplier_bill_with_source_once(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid,uuid,app.cgi_operation) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.propose_supplier_bill_with_source_once(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid,uuid,app.cgi_operation) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.propose_supplier_bill_with_source_once(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid,uuid,app.cgi_operation) TO app_user;

CREATE FUNCTION app.save_bill_draft(p_event uuid, p_id uuid, p_header jsonb, p_lines jsonb, p_links jsonb, p_expected text,
                                           p_operation app.cgi_operation) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h text := md5(jsonb_build_array(p_id, p_header, p_lines, p_links, p_expected)::text
             || CASE WHEN p_operation IS NULL THEN '' ELSE p_operation::text END);
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    IF app._draft_expect('bill', p_id, p_expected, p_event) THEN
      PERFORM app._event_begin(p_event, 'bill_update', h);
      RETURN app._draft_saved('bill', p_id, p_expected, p_event, true);
    END IF;
    PERFORM app.update_supplier_invoice(p_id, p_header, p_lines, p_links);
    IF p_operation IS NOT NULL THEN
      PERFORM app.set_cgi_operation('out', p_id, p_operation);
    END IF;
    IF p_event IS NOT NULL THEN
      PERFORM app._event_end(p_event, 'bill_update', h, p_id);
    END IF;
    RETURN app._draft_saved('bill', p_id, p_expected, p_event, false);
  END
  $$;
ALTER FUNCTION app.save_bill_draft(uuid,uuid,jsonb,jsonb,jsonb,text,app.cgi_operation) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.save_bill_draft(uuid,uuid,jsonb,jsonb,jsonb,text,app.cgi_operation) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_bill_draft(uuid,uuid,jsonb,jsonb,jsonb,text,app.cgi_operation) TO app_user;

-- 1608's form without the nature: the same work, nothing changed on the nature.
CREATE OR REPLACE FUNCTION app.save_bill_draft(p_event uuid, p_id uuid, p_header jsonb, p_lines jsonb, p_links jsonb, p_expected text) RETURNS text
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
    SELECT app.save_bill_draft(p_event, p_id, p_header, p_lines, p_links, p_expected, NULL::app.cgi_operation)
  $$;
  $ddl$;
END $migration$;

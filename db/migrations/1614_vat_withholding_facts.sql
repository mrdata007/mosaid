-- 1614 VAT withheld at the source on services and works (CGI art. 117-IV, 117-V, 247-XXXXVI): the facts the rule reads
--      (REVIEW STOP: money).
--
-- 1. The turnover of the last closed year is optional. Without it a private company counts as below the threshold:
--    nothing is withheld, the evidence keeps "turnover_unknown". A buyer recorded as a large company counts as above it.
-- 2. The company is an individual supplier when its legal form is a sole trader's. A partner recorded as a person
--    (is_company = false) brings conditional advice; his kind counts once it is chosen or a withholding is declared.
--    One function builds these terms, app._cgi_party_terms.
-- 3. The nature of a supplier bill is proposed from the supplier's last confirmed bill, can be sent with the draft
--    (same transaction), and can be corrected after the confirmation while nothing recorded relies on it. A bill the
--    Checker approved needs text.check as well.
-- 4. app.withholding_advice: what a payment would withhold, calculated by the function the payment itself uses.
--    With the books on, a supplier payment that is not reduced says so in its evidence (without_withholding); what was
--    due stays in ras_due_bp. A customer's payment is recorded as received: withholding is his duty. The amount typed is
--    the money that moves: the advice says what part of the document it settles.
-- 5. A payment, a cancellation or a cash expense typed after a later one is recorded; the later one gets a note.
-- 6. A prepared cheque or LCN handed over records the amount written on it.
-- 7. app.supplier_withholding, app.company_fiscal_get: the facts the supplier page and the company page show.
--
-- Settlements already recorded keep their stored evidence: nothing is recomputed.
-- Restated from: _cgi_ras_rate 0327, _cgi_settlement 1613, tg_cgi_allocation 1050, set_cgi_operation, _cgi_result_changed,
-- _cgi_replay_frozen, tg_cgi_check_allocation, _cgi_check_later_cash and _cgi_check_release 0328, _cheque_supplier_payment 0993,
-- save_bill_draft 1608; patched in place: _ledger_checks_purchases, instrument_give, _allocate. Same signatures, owners, grants, volatility and search_path unless said here.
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
-- A kind chosen on purpose always counts. « Recorded as a person » alone (often an import's flag) decides nothing on its own: the
-- supplier is an individual supplier, and the customer someone who withholds, only when the person declares a withholding
-- (p_declared). An auto-entrepreneur withholds nothing on his purchases (art. 117-V).
CREATE FUNCTION app._cgi_party_terms(p_company uuid,p_direction text,p_partner uuid,p_day date,p_declared boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  SELECT CASE WHEN p_direction='out' THEN (
    SELECT jsonb_build_object(
        'seller_kind',CASE WHEN p_declared AND s.cgi_kind='PRIVATE_ASSUJETTI' AND NOT s.is_company THEN 'INDIVIDUAL_SUPPLIER' ELSE s.cgi_kind END,
        'buyer_kind',CASE WHEN NOT p_declared AND co.cgi_kind='PRIVATE_ASSUJETTI' AND EXISTS (
            SELECT 1 FROM public.company_legal_details d WHERE d.company_id=p_company AND d.legal_form='Auto-entrepreneur') THEN 'OTHER' ELSE co.cgi_kind END,
        'public_procurement',co.cgi_public_procurement,'turnover_centimes',co.cgi_turnover_centimes,
        'arf_issued_on',app._cgi_arf_as_of(p_company,s.id,s.tax_certificate_date,p_day))
      FROM public.suppliers s WHERE s.company_id=p_company AND s.id=p_partner
  ) ELSE (
    SELECT jsonb_build_object(
        'seller_kind',CASE WHEN co.cgi_kind='PRIVATE_ASSUJETTI' AND EXISTS (
            SELECT 1 FROM public.company_legal_details d WHERE d.company_id=p_company
               AND d.legal_form IN ('Entreprise individuelle','Auto-entrepreneur')) THEN 'INDIVIDUAL_SUPPLIER' ELSE co.cgi_kind END,
        'buyer_kind',CASE WHEN NOT p_declared AND c.cgi_kind='PRIVATE_ASSUJETTI' AND NOT c.is_company THEN 'OTHER' ELSE c.cgi_kind END,'public_procurement',c.cgi_public_procurement,'turnover_centimes',c.cgi_turnover_centimes,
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
    -- An opening document or an earlier year: outside the rule, nothing was due, paying it whole needs no trace.
    IF evidence<>'{}' AND NOT (p.direction='out' AND evidence='{"without_withholding":true}') THEN RAISE EXCEPTION 'invalid_event'; END IF;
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
  gross:=coalesce((evidence->>'gross_centimes')::bigint,NEW.amount_centimes);
  terms:=app._cgi_party_terms(p.company_id,p.direction,coalesce(p.supplier_id,p.customer_id),p.paid_on,gross<>NEW.amount_centimes);
  lines:=app._cgi_document_lines(p.company_id,p.direction,doc,total,tax);
  IF (SELECT sum((l->>'gross')::bigint) FROM jsonb_array_elements(lines) l)<>total OR
     (SELECT sum((l->>'vat')::bigint) FROM jsonb_array_elements(lines) l)<>tax THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF evidence->>'cash_exception' IS NOT NULL AND evidence->>'cash_exception' NOT IN ('RAW_AGRI','RETURNED_CHECK','DEPOT_BANCAIRE_JUSTIFIE') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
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
    ||CASE WHEN paid_whole AND (result->>'ras_due_bp')::integer>0 THEN '{"without_withholding":true}'::jsonb ELSE '{}'::jsonb END;
  RETURN NEW;
END $$;

-- Payments, cancellations and expenses are recorded in the order they are typed. When one of them changes the result of a
-- payment (or cash expense) dated after it, that one keeps its evidence and gets a note, listed in the accounting checks.
DROP FUNCTION app._cgi_result_changed(jsonb,jsonb,jsonb,boolean);
-- p_check_due: the rate the law asks for counts too, even when nothing was withheld. No turnover = nothing due.
CREATE FUNCTION app._cgi_result_changed(frozen jsonb,prior jsonb,replayed jsonb,p_check_amounts boolean,p_check_due boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN replayed->>'status'='BLOCKED' THEN prior IS DISTINCT FROM replayed ELSE EXISTS (
    SELECT FROM jsonb_each(replayed) v
    WHERE (v.key IN ('eligible','ras_bp') OR
           (p_check_amounts AND v.key IN ('net','vat','recovered','lost','excluded','reintegration_ht','ras','lines')))
      AND frozen ? v.key AND frozen->v.key IS DISTINCT FROM v.value AND prior->v.key IS DISTINCT FROM v.value)
    OR (p_check_due AND frozen ? 'ras_due_bp'
      AND coalesce((replayed->>'ras_due_bp')::integer,0)<>coalesce((frozen->>'ras_due_bp')::integer,0)
      AND coalesce((replayed->>'ras_due_bp')::integer,0)<>coalesce((prior->>'ras_due_bp')::integer,0)) END
$$;

CREATE OR REPLACE FUNCTION app._cgi_replay_frozen(p public.payments,a public.payment_allocations,
  p_omit uuid DEFAULT NULL,p_void_payment uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
DECLARE
  f jsonb:=a.fiscal_evidence; doc uuid:=coalesce(a.invoice_id,a.supplier_invoice_id);
  lines jsonb:=f->'source_lines'; credit jsonb:=nullif(f->'credit_lines','null'::jsonb); tax bigint;
BEGIN
  IF lines IS NULL THEN
    IF p.direction='out' THEN SELECT vat_centimes INTO tax FROM public.supplier_invoices WHERE (company_id,id)=(p.company_id,doc);
    ELSE SELECT vat_centimes INTO tax FROM public.invoices WHERE (company_id,id)=(p.company_id,doc); END IF;
    lines:=app._cgi_document_lines(p.company_id,p.direction,doc,(f->>'document_total')::bigint,coalesce(tax,0));
    credit:=app._cgi_credit_lines(p.company_id,p.direction,doc,lines);
  END IF;
  RETURN app._cgi_replay(p,doc,coalesce((f->>'slot')::bigint,0),a.id,f->'terms',lines,credit,
    (f->>'gross')::bigint,p_omit,p_void_payment);
EXCEPTION WHEN raise_exception THEN
  -- Another order leaves no room for this amount on the bill's lines: a different result, never a refusal.
  RETURN jsonb_build_object('status','BLOCKED','errors',jsonb_build_array(SQLERRM));
END $$;

-- p_allocation: the later payment's allocation, null for a cash expense. p_cause: the payment or expense typed or undone.
CREATE FUNCTION app._cgi_recheck_note(p_company uuid,p_cause uuid,p_event text,p_later uuid,p_allocation uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public AS $$
DECLARE x record; cause uuid; what text; note text; author uuid:=app.current_user_id(); later_type app.chatter_record_type;
BEGIN
  SELECT p.id,p.year,p.number,p.paid_on INTO x FROM public.payments p WHERE p.company_id=p_company AND p.id=p_cause;
  IF FOUND THEN
    cause:=x.id;
    what:=format('le paiement %s/%s du %s',x.year,x.number,to_char(x.paid_on,'DD/MM/YYYY'));
    what:=CASE p_event WHEN 'recorded' THEN what||' a été enregistré' WHEN 'cancelled' THEN what||' a été annulé'
      ELSE 'l''affectation du paiement'||substr(what,length('le paiement')+1)||' a été annulée' END;
  ELSE
    SELECT format('la dépense %s/%s du %s a été enregistrée',e.year,e.number,to_char(e.expense_date,'DD/MM/YYYY')) INTO STRICT what
      FROM public.expenses e WHERE e.company_id=p_company AND e.id=p_cause;
  END IF;
  IF p_allocation IS NULL THEN
    later_type:='expense';
    note:='Dépense à recalculer : '||what||' après elle. Annulez cette dépense et saisissez-la de nouveau, ou voyez avec votre comptable.';
    author:=coalesce(author,(SELECT coalesce(e.decided_by,e.proposed_by) FROM public.expenses e WHERE e.company_id=p_company AND e.id=p_later));
  ELSE
    later_type:='payment';
    note:='Règlement à recalculer : '||what||' après lui. Annulez ce règlement et saisissez-le de nouveau, ou voyez avec votre comptable.';
    author:=coalesce(author,(SELECT p.created_by FROM public.payments p WHERE p.company_id=p_company AND p.id=p_later));
  END IF;
  -- The unique key covers a payment as the cause; an expense has no column there, its sentence names it.
  IF (cause IS NULL OR p_allocation IS NULL) AND EXISTS (SELECT 1 FROM public.record_notes n WHERE n.company_id=p_company
      AND n.record_type=later_type AND n.record_id=p_later AND n.cgi_recheck_allocation_id IS NOT DISTINCT FROM p_allocation
      AND n.body=note AND n.deleted_at IS NULL) THEN RETURN; END IF;
  INSERT INTO public.record_notes(company_id,record_type,record_id,kind,author_user_id,body,cgi_recheck_allocation_id,cgi_bounced_payment_id)
    VALUES (p_company,later_type,p_later,'note',author,note,p_allocation,CASE WHEN p_allocation IS NOT NULL THEN cause END)
    ON CONFLICT (company_id,cgi_recheck_allocation_id,cgi_bounced_payment_id) WHERE cgi_recheck_allocation_id IS NOT NULL
    DO UPDATE SET body=EXCLUDED.body,deleted_at=NULL,deleted_by=NULL;
END $$;

-- The payment typed too late was itself undone: the stored result is right again, its notes go.
CREATE FUNCTION app._cgi_recheck_clear(p public.payments,a public.payment_allocations,p_omit uuid,p_void_payment uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.record_notes n WHERE n.company_id=a.company_id AND n.cgi_recheck_allocation_id=a.id AND n.deleted_at IS NULL)
     AND NOT app._cgi_result_changed(a.fiscal_evidence,a.fiscal_evidence,app._cgi_replay_frozen(p,a,p_omit,p_void_payment),true,true) THEN
    UPDATE public.record_notes SET deleted_at=now(),deleted_by=coalesce(app.current_user_id(),author_user_id)
      WHERE company_id=a.company_id AND cgi_recheck_allocation_id=a.id AND deleted_at IS NULL;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app.tg_cgi_check_allocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE p public.payments; doc uuid:=coalesce(NEW.invoice_id,NEW.supplier_invoice_id);
  f jsonb:=NEW.fiscal_evidence; new_slot bigint:=(f->>'slot')::bigint;
  ledger_live boolean:=EXISTS (SELECT FROM public.ledger_settings s WHERE s.company_id=NEW.company_id AND s.live);
  later record; frozen jsonb; calculated jsonb; prior jsonb; check_due boolean:=ledger_live AND NEW.direction='out';
  old_day date; old_month date; new_month date; old_rate integer; due integer;
BEGIN
  SELECT * INTO STRICT p FROM public.payments WHERE (company_id,id)=(NEW.company_id,NEW.payment_id);
  FOR later IN
    SELECT q AS payment,a AS allocation,coalesce((a.fiscal_evidence->>'slot')::bigint,0) AS slot
    FROM public.payment_allocations a JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
    WHERE a.company_id=p.company_id AND a.released_at IS NULL AND a.fiscal_evidence IS NOT NULL
      AND ((p.direction='out' AND a.supplier_invoice_id=doc) OR (p.direction='in' AND a.invoice_id=doc))
      AND (q.paid_on,q.number,coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id)>(p.paid_on,p.number,new_slot,NEW.id)
    ORDER BY q.paid_on,q.number,slot,a.id
  LOOP
    frozen:=(later.allocation).fiscal_evidence;
    calculated:=app._cgi_replay_frozen(later.payment,later.allocation);
    IF app._cgi_result_changed(frozen,frozen,calculated,ledger_live,check_due) THEN
      prior:=app._cgi_replay_frozen(later.payment,later.allocation,NEW.id);
      IF app._cgi_result_changed(frozen,prior,calculated,ledger_live,check_due) THEN
        PERFORM app._cgi_recheck_note(p.company_id,p.id,'recorded',(later.payment).id,(later.allocation).id);
      END IF;
    END IF;
  END LOOP;

  IF (f->>'service_registered')::boolean THEN
    -- Moving a document's first registration may affect both its old and its new month.
    SELECT min(q.paid_on) INTO old_day FROM public.payment_allocations a
    JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
    WHERE a.company_id=p.company_id AND ((p.direction='out' AND a.supplier_invoice_id=doc) OR (p.direction='in' AND a.invoice_id=doc))
      AND a.id<>NEW.id AND a.released_at IS NULL AND (a.fiscal_evidence->>'service_registered')::boolean;
    IF old_day IS NULL OR p.paid_on<=old_day THEN
      new_month:=date_trunc('month',p.paid_on)::date;
      old_month:=date_trunc('month',old_day)::date;
      FOR later IN
        SELECT q AS payment,a.id,coalesce(a.invoice_id,a.supplier_invoice_id) AS doc,a.fiscal_evidence AS proof,
          (a.fiscal_evidence->>'ras')::bigint>0 OR check_due AS counts,
          coalesce((a.fiscal_evidence->>'slot')::bigint,0) AS slot
        FROM public.payments q JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(q.company_id,q.id)
        WHERE q.company_id=p.company_id AND q.direction=p.direction AND
          ((p.direction='out' AND q.supplier_id=p.supplier_id) OR (p.direction='in' AND q.customer_id=p.customer_id))
          AND ((q.paid_on>=p.paid_on AND q.paid_on<new_month+interval '1 month')
            OR (q.paid_on>=old_month AND q.paid_on<old_month+interval '1 month'))
          AND (q.paid_on,q.number,coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id)>(p.paid_on,p.number,new_slot,NEW.id)
          AND a.released_at IS NULL AND (a.fiscal_evidence->>'service_registered')::boolean
          AND coalesce(a.invoice_id,a.supplier_invoice_id)<>doc AND (a.fiscal_evidence->>'document_total')::bigint<=500000
        ORDER BY q.paid_on,q.number,slot,a.id
      LOOP
        CONTINUE WHEN NOT later.counts;
        due:=coalesce(app._cgi_ras_rate(later.proof->'terms',(later.proof->>'document_total')::bigint,
          app._cgi_service_basis(later.payment,later.doc,later.slot,later.id,(later.proof->>'document_total')::bigint),
          (later.proof->>'arf_valid')::boolean),0);
        old_rate:=coalesce(CASE WHEN later.proof ? 'ras_due_bp' THEN (later.proof->>'ras_due_bp')::integer
                       ELSE (later.proof->>'ras_bp')::integer END,0);
        IF due<>old_rate AND due<>coalesce(app._cgi_ras_rate(later.proof->'terms',
          (later.proof->>'document_total')::bigint,app._cgi_service_basis(later.payment,later.doc,later.slot,later.id,
          (later.proof->>'document_total')::bigint,NEW.id),(later.proof->>'arf_valid')::boolean),0) THEN
          PERFORM app._cgi_recheck_note(p.company_id,p.id,'recorded',(later.payment).id,later.id);
        END IF;
      END LOOP;
    END IF;
  END IF;
  IF (f->>'net')::bigint<>NEW.amount_centimes THEN RAISE EXCEPTION 'net_settlement_mismatch'; END IF;
  IF (f->>'ras')::bigint>0 AND f->>'certificate_ref' IS NULL THEN RAISE EXCEPTION 'ras_certificate_required'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app._cgi_check_later_cash(p public.payments,delta bigint,
  p_omit uuid DEFAULT NULL,p_void_payment uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public AS $$
DECLARE candidate public.payments; later record; cash jsonb;
  event text:=CASE WHEN p_void_payment IS NOT NULL THEN 'cancelled' WHEN p_omit IS NOT NULL THEN 'released' ELSE 'recorded' END;
BEGIN
  IF delta=0 THEN RETURN; END IF;
  FOR later IN
    SELECT q AS payment,a AS allocation,a.id,coalesce((a.fiscal_evidence->>'slot')::bigint,0) AS slot,
           (a.fiscal_evidence->>'gross')::bigint AS gross,(a.fiscal_evidence->>'eligible')::bigint AS eligible
    FROM public.payments q JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(q.company_id,q.id)
    WHERE q.company_id=p.company_id AND q.direction='out' AND q.supplier_id=p.supplier_id AND q.method='cash'
      AND q.paid_on>=p.paid_on AND q.paid_on<date_trunc('month',p.paid_on)+interval '1 month'
      AND (q.paid_on,coalesce(q.cash_fiscal_order,0),q.id)>(p.paid_on,coalesce(p.cash_fiscal_order,0),p.id)
      AND q.status NOT IN ('bounced','cancelled') AND a.released_at IS NULL AND (a.fiscal_evidence->>'cash_counted')::boolean
    ORDER BY q.paid_on,q.cash_fiscal_order,slot,a.id
  LOOP
    cash:=app._cgi_cash_history(later.payment,later.slot,later.id,p_omit,p_void_payment);
    IF app._cgi_cash_changed(later.gross,later.eligible,cash,delta,(later.payment).paid_on=p.paid_on) THEN
      PERFORM app._cgi_recheck_note(p.company_id,p.id,event,(later.payment).id,later.id);
    ELSIF event<>'recorded' THEN
      PERFORM app._cgi_recheck_clear(later.payment,later.allocation,p_omit,p_void_payment);
    END IF;
  END LOOP;
  FOR later IN
    SELECT e.* FROM public.expenses e WHERE e.company_id=p.company_id AND e.supplier_id=p.supplier_id
      AND e.paid_from='cash' AND e.status='confirmed' AND e.cash_fiscal_evidence IS NOT NULL
      AND e.expense_date>=p.paid_on AND e.expense_date<date_trunc('month',p.paid_on)+interval '1 month'
      AND (e.expense_date,coalesce(e.cash_fiscal_order,(e.cash_fiscal_evidence->>'order')::bigint,0),e.id)>
          (p.paid_on,coalesce(p.cash_fiscal_order,0),p.id)
    ORDER BY e.expense_date,e.cash_fiscal_order,e.id
  LOOP
    candidate.company_id:=p.company_id; candidate.supplier_id:=p.supplier_id; candidate.id:=later.id;
    candidate.paid_on:=later.expense_date;
    candidate.cash_fiscal_order:=coalesce(later.cash_fiscal_order,(later.cash_fiscal_evidence->>'order')::bigint);
    cash:=app._cgi_cash_history(candidate,0,candidate.id,p_omit,p_void_payment);
    IF app._cgi_cash_changed(later.total_centimes,(later.cash_fiscal_evidence->>'eligible')::bigint,cash,delta,later.expense_date=p.paid_on) THEN
      PERFORM app._cgi_recheck_note(p.company_id,p.id,event,later.id,NULL);
    ELSIF event<>'recorded' AND app._cgi_cash_eligible(later.total_centimes,cash)=(later.cash_fiscal_evidence->>'eligible')::bigint THEN
      UPDATE public.record_notes SET deleted_at=now(),deleted_by=coalesce(app.current_user_id(),author_user_id)
        WHERE company_id=p.company_id AND record_type='expense' AND record_id=later.id AND deleted_at IS NULL AND body LIKE 'Dépense à recalculer : %';
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION app._cgi_check_release(p public.payments,p_allocation uuid,p_bounce_on date) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public AS $$
DECLARE
  docs uuid[]; void_payment uuid:=CASE WHEN p_allocation IS NULL THEN p.id END;
  later record; frozen jsonb; prior jsonb; replayed jsonb; delta bigint; check_amounts boolean; check_due boolean;
BEGIN
  SELECT array_agg(DISTINCT coalesce(a.invoice_id,a.supplier_invoice_id)) INTO docs
    FROM public.payment_allocations a WHERE (a.company_id,a.payment_id)=(p.company_id,p.id)
      AND a.released_at IS NULL AND (p_allocation IS NULL OR a.id=p_allocation);
  PERFORM app._cgi_lock_document_months(p.company_id,coalesce(p.supplier_id,p.customer_id),p.direction,p.paid_on,docs);

  IF p.direction='out' AND p.method='cash' THEN
    -- A manual release restores net cash to the advance. Cancelling also removes its reservation.
    SELECT coalesce(sum(CASE WHEN a.fiscal_evidence IS NULL THEN 0
        WHEN (a.fiscal_evidence->>'cash_counted')::boolean THEN (a.fiscal_evidence->>'gross')::bigint-a.amount_centimes
        ELSE -a.amount_centimes END),0) INTO delta
      FROM public.payment_allocations a WHERE (a.company_id,a.payment_id)=(p.company_id,p.id) AND a.released_at IS NULL
        AND (p_allocation IS NULL OR a.id=p_allocation);
    delta:=-delta-CASE WHEN void_payment IS NOT NULL THEN p.amount_centimes ELSE 0 END;
    PERFORM app._cgi_check_later_cash(p,delta,p_allocation,void_payment);
  END IF;
  IF docs IS NULL THEN RETURN; END IF;
  check_due:=coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id=p.company_id FOR SHARE),false);
  check_amounts:=p_bounce_on IS NOT NULL OR check_due;
  check_due:=check_due AND p.direction='out';

  FOR later IN
    WITH service_months AS (
      SELECT DISTINCT date_trunc('month',q.paid_on)::date AS month FROM public.payment_allocations a
        JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
       WHERE a.company_id=p.company_id AND q.paid_on>=p.paid_on AND a.released_at IS NULL
         AND coalesce(a.invoice_id,a.supplier_invoice_id)=ANY(docs) AND (a.fiscal_evidence->>'service_registered')::boolean
    )
    SELECT q AS payment,a AS allocation FROM public.payments q
      JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(q.company_id,q.id)
      WHERE q.company_id=p.company_id AND q.direction=p.direction AND q.paid_on>=p.paid_on
        AND ((p.direction='out' AND q.supplier_id=p.supplier_id) OR (p.direction='in' AND q.customer_id=p.customer_id))
        AND q.id IS DISTINCT FROM void_payment AND a.id IS DISTINCT FROM p_allocation
        AND a.released_at IS NULL AND a.fiscal_evidence IS NOT NULL AND (
          coalesce(a.invoice_id,a.supplier_invoice_id)=ANY(docs)
          OR (q.id=p.id AND p.method='cash')
          OR ((a.fiscal_evidence->>'service_registered')::boolean AND (a.fiscal_evidence->>'document_total')::bigint<=500000
              AND date_trunc('month',q.paid_on)::date IN (SELECT month FROM service_months)))
  LOOP
    frozen:=(later.allocation).fiscal_evidence;
    replayed:=app._cgi_replay_frozen(later.payment,later.allocation,p_allocation,void_payment);
    IF app._cgi_result_changed(frozen,frozen,replayed,check_amounts,check_due) THEN
      prior:=app._cgi_replay_frozen(later.payment,later.allocation);
      IF app._cgi_result_changed(frozen,prior,replayed,check_amounts,check_due) THEN
        IF p_bounce_on IS NULL THEN
          PERFORM app._cgi_recheck_note(p.company_id,p.id,CASE WHEN p_allocation IS NULL THEN 'cancelled' ELSE 'released' END,
            (later.payment).id,(later.allocation).id);
          CONTINUE;
        END IF;
        INSERT INTO public.record_notes(company_id,record_type,record_id,kind,author_user_id,body,cgi_recheck_allocation_id,cgi_bounced_payment_id)
          VALUES (p.company_id,'payment',(later.payment).id,'note',app.current_user_id(),
            format('Règlement à recalculer après le rejet %s %s le %s. Lettrage %s.',
              CASE p.method WHEN 'lcn' THEN 'de l''effet' ELSE 'du chèque' END,
              left(p.instrument_number,200),p_bounce_on,(later.allocation).id),(later.allocation).id,p.id)
          ON CONFLICT (company_id,cgi_recheck_allocation_id,cgi_bounced_payment_id) WHERE cgi_recheck_allocation_id IS NOT NULL
          DO UPDATE SET body=EXCLUDED.body,deleted_at=NULL,deleted_by=NULL;
      END IF;
    ELSE PERFORM app._cgi_recheck_clear(later.payment,later.allocation,p_allocation,void_payment);
    END IF;
  END LOOP;
END $$;

DO $patch$
DECLARE body text:=pg_get_functiondef('app._ledger_checks_purchases(date)'::regprocedure); r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('JOIN public.payments cheque ON','LEFT JOIN public.payments cheque ON'),
    ('AND n.cgi_recheck_allocation_id IS NOT NULL','AND n.cgi_recheck_allocation_id IS NOT NULL AND n.deleted_at IS NULL')) x(old,new) LOOP
    IF (length(body)-length(replace(body,r.old,'')))/length(r.old)<>1 THEN RAISE EXCEPTION '1614: unexpected body of _ledger_checks_purchases'; END IF;
    body:=replace(body,r.old,r.new);
  END LOOP;
  EXECUTE body;
END $patch$;

-- A paper handed over exists: the amount written on it is recorded, reduced or not. At printing nothing is out yet, and the
-- withholding is still checked (p_given false).
DROP FUNCTION app._cheque_supplier_payment(public.issued_instruments,text,date);
CREATE FUNCTION app._cheque_supplier_payment(i public.issued_instruments,p_number text,p_day date,p_given boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE a public.issued_instrument_allocations; bank text; instrument jsonb; payment uuid;
BEGIN
  -- Take the same fiscal-month/document locks as the recorder before checking other papers' gross reservations.
  PERFORM app._cgi_lock_document_months(i.company_id,i.supplier_id,'out',p_day,ARRAY(
    SELECT document_id FROM public.issued_instrument_allocations WHERE company_id=i.company_id AND issued_instrument_id=i.id
      AND NOT released ORDER BY document_id));
  FOR a IN SELECT * FROM public.issued_instrument_allocations WHERE company_id=i.company_id AND issued_instrument_id=i.id
    AND NOT released ORDER BY document_id LOOP
    IF a.gross_centimes>app._document_open('out',a.document_id)-coalesce((SELECT sum(r.gross_centimes)
      FROM app._instrument_reservations(a.document_id) r WHERE r.holder_id<>i.id),0) THEN RAISE EXCEPTION 'over_allocated'; END IF;
  END LOOP;
  SELECT bank_name INTO STRICT bank FROM public.bank_accounts WHERE (company_id,id)=(i.company_id,i.bank_account_id);
  instrument:=jsonb_strip_nulls(jsonb_build_object('number',p_number,'bank_name',bank,'drawer_name',i.drawer_name,'due_date',i.due_date));
  IF to_regprocedure('app.record_supplier_payment(uuid,app.payment_method,bigint,date,jsonb,uuid,jsonb,text,uuid,uuid)') IS NOT NULL THEN
    payment:=app.record_supplier_payment(i.supplier_id,i.kind::app.payment_method,i.amount_centimes,p_day,
      instrument,p_bank_account_id=>i.bank_account_id);
  ELSE
    payment:=app.record_supplier_payment(i.supplier_id,i.kind::app.payment_method,i.amount_centimes,p_day,instrument);
  END IF;
  -- Bind the recorder's payment to its paper before allocating. This tenant FK identifies the
  -- reservation being fulfilled, including during the print validation savepoint.
  UPDATE public.issued_instruments SET payment_id=payment WHERE (company_id,id)=(i.company_id,i.id);
  FOR a IN SELECT * FROM public.issued_instrument_allocations WHERE company_id=i.company_id AND issued_instrument_id=i.id
    AND NOT released ORDER BY document_id LOOP
    PERFORM app._allocate(payment,a.document_id,a.amount_centimes,
      CASE WHEN p_given AND a.gross_centimes=a.amount_centimes THEN coalesce(a.fiscal,'{}')||'{"without_withholding":true}' ELSE a.fiscal END);
  END LOOP;
  RETURN payment;
END $$;
DO $patch$
DECLARE body text:=pg_get_functiondef('app.instrument_give(uuid,uuid,text,boolean,text,uuid)'::regprocedure);
  c_same constant text:='a.fiscal=coalesce(p_fiscal,''{}''::jsonb)';
  c_old constant text:='app._cheque_supplier_payment(i, l.number, app.today())';
BEGIN
  IF (length(body)-length(replace(body,c_old,'')))/length(c_old)<>1 THEN RAISE EXCEPTION '1614: unexpected body of instrument_give'; END IF;
  EXECUTE replace(body,c_old,'app._cheque_supplier_payment(i, l.number, app.today(), true)');
  -- app._allocate recognises the paper being fulfilled by its stored evidence, which has no such key.
  body:=pg_get_functiondef('app._allocate(uuid,uuid,bigint,jsonb)'::regprocedure);
  IF (length(body)-length(replace(body,c_same,'')))/length(c_same)<>1 THEN RAISE EXCEPTION '1614: unexpected body of _allocate'; END IF;
  EXECUTE replace(body,c_same,c_same||'-''without_withholding''');
END $patch$;

DO $own$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app._cgi_result_changed(jsonb,jsonb,jsonb,boolean,boolean)'::regprocedure,
    'app._cgi_replay_frozen(public.payments,public.payment_allocations,uuid,uuid)'::regprocedure,
    'app._cgi_recheck_note(uuid,uuid,text,uuid,uuid)'::regprocedure,
    'app._cgi_recheck_clear(public.payments,public.payment_allocations,uuid,uuid)'::regprocedure,
    'app.tg_cgi_check_allocation()'::regprocedure,
    'app._cgi_check_later_cash(public.payments,bigint,uuid,uuid)'::regprocedure,
    'app._cgi_check_release(public.payments,uuid,date)'::regprocedure,
    'app._cheque_supplier_payment(public.issued_instruments,text,date,boolean)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner',sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,app_user',sig);
  END LOOP;
END $own$;

-- What to withhold on this document; null when nothing is withheld. p_money: the money that moves, the advice says what part of
-- the document it settles. p_gross: that part, typed by the person. Neither: all that is owed.
-- p_payment: the advance to be applied; its own day counts then.
CREATE FUNCTION app.withholding_advice(p_direction text,p_doc uuid,p_day date,p_money bigint,p_gross bigint,p_payment uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE company uuid:=app.current_company_id(); p public.payments; total bigint; tax bigint; op text; partner uuid; person boolean:=false;
  remaining bigint; gross bigint; terms jsonb; lines jsonb; credit jsonb; r jsonb; best jsonb; presumed boolean:=false;
  low bigint; high bigint; middle bigint; near integer;
BEGIN
  IF p_money IS NOT NULL AND p_gross IS NOT NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF p_direction='out' THEN
    PERFORM app.require_permission('supplier_payments.record');
    SELECT b.total_centimes,coalesce(b.vat_centimes,0),b.cgi_operation,b.supplier_id,s.cgi_kind='PRIVATE_ASSUJETTI' AND NOT s.is_company
      INTO total,tax,op,partner,person
      FROM public.supplier_invoices b JOIN public.suppliers s ON (s.company_id,s.id)=(b.company_id,b.supplier_id)
      WHERE b.company_id=company AND b.id=p_doc AND b.kind='invoice' AND b.status='confirmed';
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
  IF gross<=0 OR gross>remaining OR p_money<=0 THEN RETURN NULL; END IF;
  terms:=app._cgi_party_terms(company,p_direction,partner,p.paid_on,false)||jsonb_build_object('document_total',total,'operation',op,
    'direction',p_direction,'method',p.method,'paid_on',p.paid_on,'enforce_art_193',false,'enforce_ras',true);
  lines:=app._cgi_document_lines(company,p_direction,p_doc,total,tax);
  credit:=app._cgi_credit_lines(company,p_direction,p_doc,lines);
  r:=app._cgi_replay(p,p_doc,9223372036854775807,p.id,terms,lines,credit,gross);
  IF (r->>'ras')::bigint=0 AND person AND op='LISTED_SERVICE' THEN
    -- Recorded as a person, nothing more: what applies if he has no company.
    presumed:=true; terms:=terms||'{"seller_kind":"INDIVIDUAL_SUPPLIER"}';
    r:=app._cgi_replay(p,p_doc,9223372036854775807,p.id,terms,lines,credit,gross);
  END IF;
  IF p_money<(r->>'net')::bigint AND (r->>'ras')::bigint>0 THEN
    -- The largest part of the document whose net is this money. The net grows with it, to a centime of rounding by line:
    -- the neighbours of the point found are read too.
    low:=p_money; high:=remaining;
    WHILE high-low>1 LOOP
      middle:=(low+high)/2;
      IF (app._cgi_replay(p,p_doc,9223372036854775807,p.id,terms,lines,credit,middle)->>'net')::bigint<=p_money THEN low:=middle; ELSE high:=middle; END IF;
    END LOOP;
    near:=least(jsonb_array_length(lines),20)+2;
    FOR middle IN REVERSE least(low+near,remaining)..greatest(low-near,1) LOOP
      r:=app._cgi_replay(p,p_doc,9223372036854775807,p.id,terms,lines,credit,middle);
      IF (r->>'net')::bigint<=p_money AND (best IS NULL OR (r->>'net')::bigint>(best->>'net')::bigint) THEN best:=r; END IF;
      EXIT WHEN (best->>'net')::bigint=p_money;
    END LOOP;
    r:=best;
  END IF;
  IF (r->>'ras')::bigint=0 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('grossCentimes',(r->>'gross')::bigint,'withheldCentimes',(r->>'ras')::bigint,'netCentimes',(r->>'net')::bigint,
    'reason',CASE WHEN op='EQUIPMENT_WORKS' THEN 'works' WHEN terms->>'buyer_kind'='PUBLIC_ENTITY' THEN 'service_public'
                  WHEN terms->>'seller_kind'='INDIVIDUAL_SUPPLIER' THEN 'service_person' ELSE 'service_large' END,
    'certificateValid',(r->>'arf_valid')::boolean,'presumed',presumed,
    'required',p_direction='out' AND NOT presumed AND coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id=company),false));
END $$;
ALTER FUNCTION app.withholding_advice(text,uuid,date,bigint,bigint,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.withholding_advice(text,uuid,date,bigint,bigint,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.withholding_advice(text,uuid,date,bigint,bigint,uuid) TO app_user;

-- The part of the VAT to withhold from this supplier (basis points), for the kinds of bills he sent in the last 12 months.
CREATE FUNCTION app.supplier_withholding(p_supplier uuid,p_today date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE company uuid:=app.current_company_id(); terms jsonb; arf boolean; kinds text[]; services integer:=0; presumed boolean:=false;
BEGIN
  PERFORM app.require_permission('partners.view');
  SELECT array_agg(DISTINCT b.cgi_operation) INTO kinds FROM public.supplier_invoices b
   WHERE b.company_id=company AND b.supplier_id=p_supplier AND b.kind='invoice' AND b.status NOT IN ('rejected','cancelled')
     AND coalesce(b.invoice_date,p_today)>(p_today-interval '12 months')::date;
  terms:=app._cgi_party_terms(company,'out',p_supplier,p_today,false)||jsonb_build_object('paid_on',p_today);
  SELECT c.status='valid' INTO arf FROM app.supplier_tax_certificate((terms->>'arf_issued_on')::date,p_today) c;
  -- 10 000 DH: above the small services
  IF 'LISTED_SERVICE'=ANY(kinds) THEN
    services:=coalesce(app._cgi_ras_rate(terms||'{"operation":"LISTED_SERVICE"}',1000000,1000000,arf),0);
    IF services=0 AND EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id=company AND s.id=p_supplier
         AND s.cgi_kind='PRIVATE_ASSUJETTI' AND NOT s.is_company) THEN
      services:=app._cgi_ras_rate(terms||'{"operation":"LISTED_SERVICE","seller_kind":"INDIVIDUAL_SUPPLIER"}',1000000,1000000,arf);
      presumed:=services>0;
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'worksBp',CASE WHEN 'EQUIPMENT_WORKS'=ANY(kinds) THEN app._cgi_ras_rate(terms||'{"operation":"EQUIPMENT_WORKS"}',1000000,1000000,arf) ELSE 0 END,
    'servicesBp',services,'servicesPresumed',presumed);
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

ALTER FUNCTION app._cgi_party_terms(uuid,text,uuid,date,boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_party_terms(uuid,text,uuid,date,boolean) FROM PUBLIC,app_user;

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

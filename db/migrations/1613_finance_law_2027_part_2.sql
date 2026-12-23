-- 1613 Finance law 2027 (no 60-26, BO 7568 bis of 11 December 2026), article 7, second part (REVIEW STOP: money).
--
-- 1. A DOCUMENTED BANK DEPOSIT IS AN ACCEPTED WAY OF PAYING A PURCHASE. The law adds the deposit to the list of CGI
--    art. 11-II (deductible cost) and art. 106-II (recoverable VAT). No date of its own is given for these two articles,
--    so it holds for payments made from 1 January 2027.
--
--      cash purchase, DEPOT_BANCAIRE_JUSTIFIE with a reference, paid_on >= 2027-01-01: not counted as cash (as RAW_AGRI)
--      the same paid before 2027-01-01, or without a reference: unchanged, counted against the daily / monthly ceilings
--
--    The result keeps "cash_counted" in the evidence of the allocation. app._cgi_cash_history, _cgi_check_later_cash and
--    tg_cgi_check_cash (0328) read that value, so a payment spared here leaves the ceiling whole for the other payments.
--    Restated from 0327 (the only definition); the cash_counted line is the only change. Same signature, owner, grants,
--    volatility and search_path. Settlements already recorded keep their stored evidence: nothing is recomputed.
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
  IF ras_due_bp IS NULL AND ras_required THEN errors:=array_append(errors,'last_closed_turnover_ht_required'); END IF;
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
    'art_193_warning',art_193,'ras_required',ras_required,'ras_due_bp',ras_due_bp,'service_basis',service);
END $$;

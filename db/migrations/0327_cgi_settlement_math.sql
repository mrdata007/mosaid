-- Published CGI settlement rules. Amounts and returned line shares are integer MAD centimes.
CREATE OR REPLACE FUNCTION app.supplier_tax_certificate(p_issued_on date, p_today date)
  RETURNS TABLE (expires_on date, status text) LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT expiry, CASE WHEN p_issued_on IS NULL OR p_today IS NULL OR p_issued_on>p_today THEN 'missing'
                      WHEN p_today<expiry THEN 'valid' ELSE 'expired' END
  FROM (SELECT (p_issued_on + interval '6 months')::date AS expiry) d
$$;

-- Each installment uses the difference between two cumulative curves. Sequential half-up
-- rounding on the remaining weights conserves every centime, including on mixed-rate bills.
CREATE OR REPLACE FUNCTION app._cgi_apportion(p_amount bigint,p_weights bigint[]) RETURNS bigint[]
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE left_amount bigint := p_amount; denominator numeric; w bigint; share bigint; parts bigint[] := '{}';
BEGIN
  SELECT coalesce(sum(v),0) INTO denominator FROM unnest(p_weights) v;
  IF p_amount<0 OR p_amount>denominator THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  FOREACH w IN ARRAY p_weights LOOP
    IF w IS NULL OR w<0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    share := coalesce(round(left_amount::numeric*w/nullif(denominator,0)),0)::bigint;
    parts := array_append(parts,share);
    left_amount := left_amount-share; denominator := denominator-w;
  END LOOP;
  RETURN parts;
END $$;

-- Shared by settlement and the upgrade of original, immutable allocation evidence.
CREATE OR REPLACE FUNCTION app._cgi_art193(p_method text,p_total bigint,p_proof jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT p_method='cash' AND p_total>=2000000 AND NOT (
    nullif(btrim(p_proof->>'exception_reference'),'') IS NOT NULL AND
    (coalesce(p_proof->>'cash_exception' IN ('RETURNED_CHECK','DEPOT_BANCAIRE_JUSTIFIE'),false) OR
     (coalesce(p_proof->>'cash_exception'='RAW_AGRI',false) AND NOT coalesce((p_proof->>'between_traders')::boolean,false))))
$$;
ALTER FUNCTION app._cgi_art193(text,bigint,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_art193(text,bigint,jsonb) FROM PUBLIC;

-- The rate recorded as evidence is independent of whether a withholding was declared.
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
    ELSIF seller='INDIVIDUAL_SUPPLIER' OR (threshold IS NOT NULL AND (buyer IN ('CREDIT_INSTITUTION','INSURER') OR turnover>=threshold)) THEN
      rate:=CASE WHEN p_arf THEN 7500 ELSE 10000 END;
    ELSIF threshold IS NOT NULL AND buyer IN ('PRIVATE_ASSUJETTI','LARGE_CORP_ASSUJETTI') AND turnover IS NULL THEN
      -- Without the last closed turnover the rate is unknown: refused when required, null as evidence.
      RETURN NULL;
    END IF;
  END IF;
  RETURN rate;
END $$;
ALTER FUNCTION app._cgi_ras_rate(jsonb,bigint,bigint,boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_ras_rate(jsonb,bigint,bigint,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._cgi_cash_eligible(p_gross bigint,p_history jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT least(p_gross,greatest(0,500000-coalesce((p_history->>'cash_today')::bigint,0)),
                       greatest(0,5000000-coalesce((p_history->>'cash_month')::bigint,0)))
$$;
ALTER FUNCTION app._cgi_cash_eligible(bigint,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_cash_eligible(bigint,jsonb) FROM PUBLIC;

-- Only the allocation writer constructs these inputs. This pure function is also the
-- entry point for the CI comparison with fiscal/cgi_firewall.py.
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
  cash_counted := cash AND purchase AND NOT (documented AND coalesce(exception='RAW_AGRI',false));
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
ALTER FUNCTION app._cgi_apportion(bigint,bigint[]) OWNER TO app_owner;
ALTER FUNCTION app._cgi_settlement(jsonb,jsonb,jsonb,bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_apportion(bigint,bigint[]),app._cgi_settlement(jsonb,jsonb,jsonb,bigint) FROM PUBLIC,app_user;

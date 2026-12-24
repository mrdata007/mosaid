-- 1615 VAT of a bill or an invoice that has a credit note (REVIEW STOP: money).
--
-- 1. A payment recorded after a credit note settles what is left on each line after the credits: a line paid beyond its
--    new amount is given back whole, and the other lines receive it. A payment's VAT share can be negative; the last
--    payment brings every line to bill less credits. The evidence says so in its terms ("credit_rule": 2).
-- 2. VAT withheld is never negative and always leaves something to pay. What was withheld in excess counts against the
--    VAT of the next payments of the same bill; app.bill_withheld_excess gives what remains in excess.
-- 3. The VAT return, purchases: a bill with a credit note has its own row, dated the credit's day (kind "bill", no
--    payment, flag "credit_note"). Settled bill: the VAT of each rate is bill less credits. Open bill: never more than
--    that. VAT given back comes off the prorata at which it was deducted. The row is recalculated from the start of the
--    bill, so it goes when a later payment does the work itself. A bill recorded before the books start has no row.
-- 4. The VAT lost to the cash limit follows in proportion, with one entry on the credit's day (or the first day of the
--    first period not declared yet, or of the first open month). The bills already recorded get theirs here.
--
-- Settlements, entries and returns already recorded keep what they hold. Evidence without "credit_rule" is replayed as
-- it was calculated. Bills and invoices without a credit note: nothing changes.
-- Restated from: _cgi_settlement 1614, _cgi_unpaid_lines, _cgi_replay and _cgi_allocation_history 0328,
-- _ledger_vat_ded_state and _cgi_post_allocation 0329; patched in place: tg_cgi_allocation, withholding_advice,
-- _cgi_ledger_lines, tg_cgi_post_allocation, _ledger_pending_events, _ledger_vat_deduction_items.
-- Guarded on 0332 as in 1050, 1613 and 1614, for the upgrade tests that apply the later migrations first.
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0332') THEN RETURN; END IF;
  EXECUTE $ddl$
-- The rule of a new settlement: 2 as soon as a credit note changed a line. A released payment alone changes nothing.
CREATE FUNCTION app._cgi_credit_terms(p_terms jsonb,p_lines jsonb,p_credit jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN p_credit IS NULL OR p_credit=p_lines THEN p_terms ELSE p_terms||'{"credit_rule":2}'::jsonb END
$$;

-- What the VAT of one rate must come to: the whole of it on a settled bill, never more (nor less than zero) before.
CREATE FUNCTION app._cgi_credit_cap(p_paid bigint,p_net bigint,p_settled boolean) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN p_settled THEN p_net ELSE least(greatest(p_paid,0),greatest(p_net,0)) END
$$;
-- The part of it lost to the cash limit: same proportion as what was paid.
CREATE FUNCTION app._cgi_credit_lost(p_lost bigint,p_paid bigint,p_cap bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN p_paid=p_cap THEN p_lost WHEN p_paid<=0 THEN 0 ELSE round(p_lost::numeric*p_cap/p_paid)::bigint END
$$;

-- What the row of the credit note adds at each prorata, for one VAT rate of a bill. The VAT given back comes off the
-- percentages at which it was deducted, in proportion: first on its own line, then on the rate.
-- p_moves: the shares of the payments in their order, {line, p, vat, lost}.
CREATE FUNCTION app._cgi_credit_prorata(p_moves jsonb,p_due_vat bigint,p_due_lost bigint)
RETURNS TABLE(prorata integer,vat bigint,lost bigint)
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,app AS $$
DECLARE quantity text; due bigint; m record; line_of text[]; at integer[]; held bigint[]; weights bigint[]; parts bigint[];
  rest bigint; pass integer; i integer; last_at integer; added jsonb:='{}';
BEGIN
  IF (SELECT count(DISTINCT (x->>'p')::integer) FROM jsonb_array_elements(p_moves) x)=1 THEN
    RETURN QUERY SELECT min((x->>'p')::integer),(p_due_vat-sum((x->>'vat')::bigint))::bigint,(p_due_lost-sum((x->>'lost')::bigint))::bigint
      FROM jsonb_array_elements(p_moves) x;
    RETURN;
  END IF;
  FOREACH quantity IN ARRAY ARRAY['vat','lost'] LOOP
    due:=CASE quantity WHEN 'vat' THEN p_due_vat ELSE p_due_lost END;
    line_of:='{}'; at:='{}'; held:='{}'; last_at:=NULL;
    FOR m IN SELECT coalesce(x->>'line','') AS line,(x->>'p')::integer AS p,(x->>quantity)::bigint AS amount
               FROM jsonb_array_elements(p_moves) WITH ORDINALITY y(x,n) ORDER BY n LOOP
      rest:=greatest(-m.amount,0);
      FOR pass IN 1..2 LOOP
        EXIT WHEN rest=0;
        SELECT array_agg(CASE WHEN pass=2 OR l=m.line THEN greatest(h,0) ELSE 0 END ORDER BY n) INTO weights FROM unnest(line_of,held) WITH ORDINALITY u(l,h,n);
        CONTINUE WHEN weights IS NULL;
        parts:=app._cgi_apportion(least(rest,(SELECT sum(w) FROM unnest(weights) w))::bigint,weights);
        FOR i IN 1..cardinality(held) LOOP held[i]:=held[i]-parts[i]; rest:=rest-parts[i]; END LOOP;
      END LOOP;
      IF m.amount>0 OR rest>0 THEN
        line_of:=line_of||m.line; at:=at||m.p; held:=held||CASE WHEN m.amount>0 THEN m.amount ELSE -rest END;
      END IF;
      IF m.amount>0 OR last_at IS NULL THEN last_at:=m.p; END IF;
    END LOOP;
    -- Then the bill less its credits: less comes off what is held, more first fills what is below zero.
    rest:=due-coalesce((SELECT sum(h) FROM unnest(held) h),0);
    IF rest<>0 AND cardinality(held)>0 THEN
      SELECT array_agg(greatest(-sign(rest)*h,0)::bigint ORDER BY n) INTO weights FROM unnest(held) WITH ORDINALITY u(h,n);
      parts:=app._cgi_apportion(least(abs(rest),(SELECT sum(w) FROM unnest(weights) w))::bigint,weights);
      FOR i IN 1..cardinality(held) LOOP held[i]:=held[i]+sign(rest)*parts[i]; END LOOP;
      rest:=due-(SELECT sum(h) FROM unnest(held) h);
      -- What is still to add is shared like what is given back.
      IF rest>0 AND (SELECT max(h) FROM unnest(held) h)>0 THEN
        SELECT array_agg(h*(rest/t+1) ORDER BY n) INTO weights FROM (SELECT greatest(h,0) AS h,n,sum(greatest(h,0)) OVER ()::bigint AS t FROM unnest(held) WITH ORDINALITY u(h,n)) k;
        parts:=app._cgi_apportion(rest,weights);
        FOR i IN 1..cardinality(held) LOOP held[i]:=held[i]+parts[i]; END LOOP;
        rest:=0;
      END IF;
    END IF;
    at:=at||last_at; held:=held||rest;
    added:=added||jsonb_build_object(quantity,(SELECT jsonb_object_agg(k.p,k.h) FROM (SELECT p,sum(h) AS h FROM unnest(at,held) u(p,h) GROUP BY p) k));
  END LOOP;
  RETURN QUERY SELECT k.p,(coalesce((added->'vat'->>(k.p::text))::bigint,0)-k.v)::bigint,(coalesce((added->'lost'->>(k.p::text))::bigint,0)-k.l)::bigint
    FROM (SELECT (x->>'p')::integer AS p,sum((x->>'vat')::bigint) AS v,sum((x->>'lost')::bigint) AS l FROM jsonb_array_elements(p_moves) x GROUP BY 1) k;
END $$;

CREATE OR REPLACE FUNCTION app._cgi_allocation_history(p public.payments,p_doc uuid,p_slot bigint,p_allocation uuid,p_omit uuid DEFAULT NULL,p_void_payment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  WITH own AS (
    SELECT a.amount_centimes,a.fiscal_evidence AS f FROM public.payment_allocations a
    JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
    WHERE a.company_id=p.company_id AND ((p.direction='out' AND a.supplier_invoice_id=p_doc) OR (p.direction='in' AND a.invoice_id=p_doc))
      AND a.released_at IS NULL AND a.id IS DISTINCT FROM p_omit AND a.payment_id IS DISTINCT FROM p_void_payment
      AND (q.paid_on,q.number,coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id)<(p.paid_on,p.number,p_slot,p_allocation)
  ), basis AS (
    SELECT f->>'ras_bp' AS rate,sum((f->>'vat')::bigint) AS vat,sum((f->>'ras')::bigint) AS ras FROM own WHERE f IS NOT NULL GROUP BY 1
  )
  SELECT jsonb_build_object(
    'previous',coalesce((SELECT sum(coalesce((f->>'gross')::bigint,amount_centimes)) FROM own),0),
    'ras_bases',coalesce((SELECT jsonb_object_agg(rate,vat) FROM basis),'{}'::jsonb),
    'ras_taken',coalesce((SELECT jsonb_object_agg(rate,ras) FROM basis),'{}'::jsonb))
    || CASE WHEN p.direction='out' AND p.method='cash' THEN app._cgi_cash_history(p,p_slot,p_allocation,p_omit,p_void_payment) ELSE '{}'::jsonb END
$$;

-- What is left on each line after the credits and the earlier payments. Rule 2: the exact amounts; a line paid beyond its
-- new amount carries "back", the share to give back of what the cash limit took on it.
CREATE OR REPLACE FUNCTION app._cgi_unpaid_lines(p public.payments,p_doc uuid,p_slot bigint,p_allocation uuid,p_lines jsonb,p_credit jsonb,p_omit uuid,p_void_payment uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
 WITH original AS (
   SELECT l AS body,(l->>'id')::uuid AS id,n::int FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l,n)
 ), paid AS (
   SELECT a.amount_centimes,a.fiscal_evidence FROM public.payment_allocations a
   JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
   WHERE a.company_id=p.company_id AND a.released_at IS NULL AND a.id IS DISTINCT FROM p_omit AND a.payment_id IS DISTINCT FROM p_void_payment AND
     ((p.direction='in' AND a.invoice_id=p_doc) OR (p.direction='out' AND a.supplier_invoice_id=p_doc))
     AND (q.paid_on,q.number,coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id)<(p.paid_on,p.number,p_slot,p_allocation)
 ), legacy AS (
   SELECT app._cgi_apportion(coalesce((SELECT sum(amount_centimes) FROM paid WHERE fiscal_evidence IS NULL),0)::bigint,
     array_agg((body->>'gross')::bigint ORDER BY n)) parts FROM original
 ), shares AS (
   SELECT x.id,x.ht+x.vat AS gross,x.vat,x.lost,x.reintegration_ht AS charge FROM paid a
     CROSS JOIN LATERAL jsonb_to_recordset(a.fiscal_evidence->'lines') x(id uuid,ht bigint,vat bigint,lost bigint,reintegration_ht bigint)
   UNION ALL
   SELECT o.id,legacy.parts[o.n],coalesce(round((o.body->>'vat')::numeric*legacy.parts[o.n]/nullif((o.body->>'gross')::bigint,0)),0)::bigint,0,0
     FROM original o,legacy
 ), remaining AS (
   SELECT n,l,((l->>'gross')::bigint-coalesce(sum(s.gross),0))::bigint AS gross,((l->>'vat')::bigint-coalesce(sum(s.vat),0))::bigint AS vat,
     coalesce(sum(s.vat),0) AS paid_vat,coalesce(sum(s.gross-s.vat),0) AS paid_ht,coalesce(sum(s.lost),0) AS lost,coalesce(sum(s.charge),0) AS charge
     FROM jsonb_array_elements(p_credit) WITH ORDINALITY x(l,n) LEFT JOIN shares s ON s.id=(l->>'id')::uuid GROUP BY n,l
 )
 SELECT jsonb_agg(l||jsonb_build_object('vat',vat,'gross',gross)
   ||CASE WHEN gross<=0 AND (gross<>0 OR vat<>0) THEN jsonb_build_object('back',jsonb_build_object(
       'lost',coalesce(round(lost*vat/nullif(paid_vat,0)),0),
       'reintegration_ht',coalesce(round(charge*(gross-vat)/nullif(paid_ht,0)),0))) ELSE '{}'::jsonb END ORDER BY n) FROM remaining
$$;

CREATE OR REPLACE FUNCTION app._cgi_replay(p public.payments,p_doc uuid,p_slot bigint,p_allocation uuid,
  p_terms jsonb,p_lines jsonb,p_credit jsonb,p_gross bigint,p_omit uuid DEFAULT NULL,p_void_payment uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
DECLARE history jsonb:=app._cgi_allocation_history(p,p_doc,p_slot,p_allocation,p_omit,p_void_payment);
BEGIN
  IF p_terms->>'operation'='LISTED_SERVICE' THEN
    history:=history||jsonb_build_object('service_month',app._cgi_service_basis(p,p_doc,p_slot,p_allocation,(p_terms->>'document_total')::bigint,p_omit,p_void_payment),
                                         'service_registered',true);
  END IF;
  IF p_credit IS NOT NULL THEN
    p_lines:=app._cgi_unpaid_lines(p,p_doc,p_slot,p_allocation,p_lines,p_credit,p_omit,p_void_payment);
    IF p_terms->>'credit_rule' IS NULL THEN
      -- The settlements recorded before rule 2, and the documents without a credit note.
      SELECT jsonb_agg((l-'back')||jsonb_build_object('vat',greatest(0,(l->>'vat')::bigint),
          'gross',greatest(0,(l->>'gross')::bigint-(l->>'vat')::bigint)+greatest(0,(l->>'vat')::bigint)) ORDER BY n)
        INTO p_lines FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l,n);
    END IF;
    history:=history||jsonb_build_object('previous',0);
  END IF;
  RETURN app._cgi_settlement(p_lines,p_terms,history,p_gross);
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
  -- Rule 2 (1615): what the lines paid beyond their new amount give back, and the part of it within the cash limit.
  exact_lines boolean := p_terms->>'credit_rule'='2'; moved bigint := 0; moved_ok bigint := 0;
BEGIN
  SELECT array_agg(CASE WHEN x ? 'back' THEN 0 ELSE (x->>'gross')::bigint END ORDER BY n),array_agg((x->>'vat')::bigint ORDER BY n),
    sum((x->>'gross')::bigint) FILTER (WHERE NOT x ? 'back'),coalesce(-sum((x->>'gross')::bigint) FILTER (WHERE x ? 'back'),0),
    coalesce(sum((x->'back'->>'lost')::bigint+(x->'back'->>'reintegration_ht')::bigint),0)
  INTO weights,taxes,total,moved,moved_ok FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS a(x,n);
  moved_ok := moved+moved_ok;
  IF total IS NULL OR p_gross IS NULL OR p_gross<=0 OR previously<0 OR previously+p_gross+moved>total THEN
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
  after_gross := app._cgi_apportion(previously+p_gross+moved,weights);
  allowed_gross := app._cgi_apportion(least(greatest(previously+eligible+moved_ok,previously),previously+p_gross+moved),weights);
  FOR i IN 1..cardinality(weights) LOOP
    l := p_lines->(i-1); permanent:=coalesce((l->>'excluded')::boolean,false);
    IF l ? 'back' THEN
      portion:=(l->>'gross')::bigint; vat:=taxes[i];
      denied:=CASE WHEN purchase THEN (l->'back'->>'lost')::bigint ELSE 0 END;
      line_reintegration:=CASE WHEN purchase THEN (l->'back'->>'reintegration_ht')::bigint ELSE 0 END;
    ELSE
      IF taxes[i] IS NULL OR (NOT coalesce(exact_lines,false) AND (taxes[i]<0 OR taxes[i]>weights[i])) THEN RAISE EXCEPTION 'invalid_amount'; END IF;
      old_vat := coalesce(round(taxes[i]::numeric*before_gross[i]/nullif(weights[i],0)),0);
      new_vat := coalesce(round(taxes[i]::numeric*after_gross[i]/nullif(weights[i],0)),0);
      allowed_vat := coalesce(round(taxes[i]::numeric*allowed_gross[i]/nullif(weights[i],0)),0);
      portion:=after_gross[i]-before_gross[i]; vat:=new_vat-old_vat;
      denied:=new_vat-allowed_vat;
      line_reintegration:=CASE WHEN purchase THEN after_gross[i]-allowed_gross[i]-denied ELSE 0 END;
    END IF;
    settled_vat:=settled_vat+vat; non_deductible:=non_deductible+line_reintegration;
    IF purchase AND permanent THEN excluded:=excluded+vat;
    ELSIF purchase THEN cash_lost:=cash_lost+denied; recovered:=recovered+vat-denied; END IF;
    shares:=shares||jsonb_build_array(jsonb_build_object('id',l->'id','rate_bp',l->'rate_bp','assets',coalesce(l->'assets','false'),
      'ht',portion-vat,'vat',vat,'recovered',CASE WHEN purchase AND NOT permanent THEN vat-denied ELSE 0 END,
      'excluded',CASE WHEN purchase AND permanent THEN vat ELSE 0 END,'lost',CASE WHEN purchase AND NOT permanent THEN denied ELSE 0 END,
      'reintegration_ht',line_reintegration));
  END LOOP;
  prior_basis:=coalesce((p_history->'ras_bases'->>(rate::text))::bigint,0);
  IF exact_lines THEN
    -- What was withheld in excess counts first; at least one centime stays to pay.
    ras:=round((prior_basis+settled_vat)::numeric*rate/10000)-coalesce((p_history->'ras_taken'->>(rate::text))::bigint,0);
    ras:=greatest(0,least(ras,p_gross-1));
  ELSE
    ras:=round((prior_basis+settled_vat)::numeric*rate/10000)-round(prior_basis::numeric*rate/10000);
  END IF;
  RETURN jsonb_build_object('status','ACCEPTED','gross',p_gross,'net',p_gross-ras,'eligible',eligible,'vat',settled_vat,
    'recovered',recovered,'lost',cash_lost,'excluded',excluded,'reintegration_ht',non_deductible,'ras',ras,'ras_bp',rate,
    'arf_valid',arf,'cash_counted',cash_counted,'service_registered',op='LISTED_SERVICE','lines',shares,
    'art_193_warning',art_193,'ras_required',ras_required,'ras_due_bp',ras_due_bp,'service_basis',service,
    'turnover_unknown',ras_due_bp IS NULL);
END $$;

-- The deductions counted on p_as_of: the frozen shares of each payment, then one row per rate for the bills with a credit note.
CREATE OR REPLACE FUNCTION app._ledger_vat_ded_state(p_company uuid, p_as_of date, p_known_at timestamptz DEFAULT NULL,
                                    p_omit uuid[] DEFAULT '{}'::uuid[])
  RETURNS TABLE (r_kind text, r_doc uuid, r_pay uuid, r_eff date, r_rate integer, r_assets boolean, r_base bigint, r_vat bigint,
                 r_lost bigint, r_prorata integer, r_excluded text, r_flag text,
                 aid uuid, first_end date, model_base bigint, model_vat bigint, model_lost bigint, bill_basis jsonb, cash_excess bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
BEGIN
 IF p_known_at IS NOT NULL OR (
      NOT EXISTS(SELECT 1 FROM public.payment_allocations a
        WHERE a.company_id=p_company AND a.fiscal_evidence IS NOT NULL AND a.direction='out')
      AND NOT EXISTS(SELECT 1 FROM public.expenses e
        WHERE e.company_id=p_company AND e.cash_fiscal_evidence IS NOT NULL)) THEN
   RETURN QUERY SELECT * FROM app._ledger_vat_historical_state(p_company,p_as_of,p_known_at,p_omit);
   RETURN;
 END IF;
 RETURN QUERY
 WITH counted AS MATERIALIZED (
   SELECT h.r_kind,h.r_doc,h.r_pay,h.r_eff,h.r_rate,h.r_assets,coalesce(t.ht,h.r_base) AS base,coalesce(t.vat,h.r_vat) AS vat,
     coalesce(t.lost,(e.cash_fiscal_evidence->>'lost')::bigint,h.r_lost) AS lost,h.r_prorata,h.r_excluded,h.r_flag,h.aid,h.first_end,
     coalesce(t.ht,h.model_base) AS model_base,coalesce(t.vat,h.model_vat) AS model_vat,coalesce(t.lost,h.model_lost) AS model_lost,
     h.bill_basis,h.cash_excess,a.id AS frozen
   FROM app._ledger_vat_historical_state(p_company,p_as_of,p_known_at,p_omit) h
   LEFT JOIN public.payment_allocations a ON (a.company_id,a.id)=(p_company,h.aid)
     AND NOT coalesce((a.fiscal_evidence->>'preserve_filed_split')::boolean,false)
   LEFT JOIN public.expenses e ON h.r_kind='expense' AND (e.company_id,e.id)=(p_company,h.r_doc)
   LEFT JOIN LATERAL (
     SELECT sum(x.ht)::bigint AS ht,sum(x.vat-x.excluded)::bigint AS vat,sum(x.lost)::bigint AS lost
     FROM jsonb_to_recordset(a.fiscal_evidence->'lines') x(rate_bp int,assets boolean,ht bigint,vat bigint,lost bigint,excluded bigint)
     WHERE x.rate_bp=h.r_rate AND x.assets=h.r_assets AND x.excluded=0
   ) t ON true
 ), credited AS MATERIALIZED (
   -- A bill recorded before the books has no VAT of its own there: its payments' own shares are all there is to count.
   SELECT c.corrects_id AS doc,max(c.invoice_date) AS day FROM public.supplier_invoices c
    WHERE c.company_id=p_company AND c.kind='credit_note' AND c.status='confirmed' AND c.corrects_id IS NOT NULL AND c.invoice_date<=p_as_of
      AND EXISTS (SELECT 1 FROM public.ledger_entries e JOIN public.ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id)
                   WHERE e.company_id=p_company AND e.source_type='supplier_invoice' AND e.source_id=c.corrects_id AND e.source_event='confirm'
                     AND l.vat_base_centimes IS NOT NULL AND l.vat_rate_bp IS NOT NULL)
    GROUP BY 1
 ), paid AS (
   -- The bills settled by at least one payment with its own evidence, and whether nothing is left to pay on them.
   SELECT q.r_doc AS doc,q.day,sum(coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes))>=max(q.total) AS settled
     FROM (SELECT DISTINCT c.r_doc,c.aid,c.frozen,d.day,(c.bill_basis->>0)::bigint AS total
             FROM counted c JOIN credited d ON d.doc=c.r_doc WHERE c.r_kind='bill') q
     JOIN public.payment_allocations a ON (a.company_id,a.id)=(p_company,q.aid)
    GROUP BY 1,2 HAVING bool_or(q.frozen IS NOT NULL AND a.fiscal_evidence IS NOT NULL)
 ), rates AS (
   SELECT c.r_doc,b.day,b.settled,c.r_rate,c.r_assets,sum(s.base)::bigint AS base,sum(s.vat)::bigint AS vat,sum(s.lost)::bigint AS lost,
     jsonb_agg(jsonb_build_object('line',s.id,'p',c.r_prorata,'vat',s.vat,'lost',s.lost)
       ORDER BY p.paid_on,p.number,coalesce((a.fiscal_evidence->>'slot')::bigint,0),a.id,s.n) AS moves,
     max(c.r_excluded) AS excluded,(array_agg(c.bill_basis))[1] AS basis
     FROM counted c JOIN paid b ON b.doc=c.r_doc
     JOIN public.payment_allocations a ON (a.company_id,a.id)=(p_company,c.aid)
     JOIN public.payments p ON (p.company_id,p.id)=(p_company,a.payment_id)
     CROSS JOIN LATERAL (SELECT coalesce(jsonb_agg(x ORDER BY n) FILTER (WHERE c.frozen IS NOT NULL AND (x->>'rate_bp')::integer=c.r_rate
           AND (x->>'assets')::boolean=c.r_assets AND (x->>'excluded')::bigint=0),'[]') AS own
         FROM jsonb_array_elements(a.fiscal_evidence->'lines') WITH ORDINALITY y(x,n)) f
     CROSS JOIN LATERAL (
       SELECT x->>'id' AS id,(x->>'ht')::bigint AS base,(x->>'vat')::bigint AS vat,(x->>'lost')::bigint AS lost,n FROM jsonb_array_elements(f.own) WITH ORDINALITY y(x,n)
       UNION ALL SELECT NULL,c.base,c.vat,c.lost,0 WHERE f.own='[]') s
    WHERE c.r_kind='bill' GROUP BY 1,2,3,4,5
 ), due AS (
   SELECT r.*,app._cgi_credit_cap(r.base,b.base,r.settled) AS due_base,app._cgi_credit_cap(r.vat,b.vat,r.settled) AS due_vat
     FROM rates r CROSS JOIN LATERAL (
       SELECT (r.basis->3->>(k.n::int-1))::bigint AS base,(r.basis->4->>(k.n::int-1))::bigint AS vat
         FROM jsonb_array_elements(r.basis->1) WITH ORDINALITY k(rate,n)
        WHERE k.rate::text::integer=r.r_rate AND (r.basis->2->>(k.n::int-1))::boolean=r.r_assets) b
 )
 SELECT c.r_kind,c.r_doc,c.r_pay,c.r_eff,c.r_rate,c.r_assets,c.base,c.vat,c.lost,c.r_prorata,c.r_excluded,c.r_flag,
   c.aid,c.first_end,c.model_base,c.model_vat,c.model_lost,c.bill_basis,c.cash_excess FROM counted c
 UNION ALL
 SELECT 'bill',d.r_doc,NULL,d.day,d.r_rate,d.r_assets,s.base,s.vat,s.lost,s.prorata,d.excluded,NULL,
   NULL,NULL,NULL,NULL,NULL,NULL,NULL
   FROM due d CROSS JOIN LATERAL (
     SELECT x.prorata,x.vat,x.lost,CASE WHEN row_number() OVER (ORDER BY x.prorata)=1 THEN d.due_base-d.base ELSE 0 END AS base
       FROM app._cgi_credit_prorata(d.moves,d.due_vat,app._cgi_credit_lost(d.lost,d.vat,d.due_vat)) x) s
  WHERE (s.base,s.vat,s.lost)<>(0,0,0);
END $$;

-- VAT lost to the cash limit, bills with a credit note: every event that can change it, not recorded in the books yet.
CREATE FUNCTION app._cgi_credit_loss_events(p_company uuid,p_bill uuid DEFAULT NULL)
RETURNS TABLE(bill uuid,source_id uuid,source_event text,day date,ts timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
  WITH bills AS MATERIALIZED (
    SELECT c.corrects_id AS id FROM public.supplier_invoices c
     WHERE c.company_id=p_company AND c.kind='credit_note' AND c.status='confirmed' AND c.corrects_id IS NOT NULL
       AND (p_bill IS NULL OR c.corrects_id=p_bill)
    INTERSECT
    SELECT a.supplier_invoice_id FROM public.payment_allocations a
     WHERE a.company_id=p_company AND a.direction='out' AND a.fiscal_evidence IS NOT NULL
       AND (p_bill IS NULL OR a.supplier_invoice_id=p_bill) AND (a.fiscal_evidence->>'lost')::bigint>0
  ), events AS (
    SELECT b.id AS bill,c.id,'confirm:credit' AS event,c.invoice_date AS day,c.decided_at AS ts
      FROM bills b JOIN public.supplier_invoices c ON c.company_id=p_company AND c.corrects_id=b.id AND c.kind='credit_note' AND c.status='confirmed'
    UNION ALL
    SELECT b.id,a.id,z.event,z.day,z.ts FROM bills b
      JOIN public.payment_allocations a ON a.company_id=p_company AND a.supplier_invoice_id=b.id AND a.fiscal_evidence IS NOT NULL
      CROSS JOIN LATERAL (VALUES ('record:credit',(a.fiscal_evidence->>'applied_on')::date,a.created_at),
                                 ('release:credit',a.released_on,a.released_at)) z(event,day,ts)
     WHERE z.day IS NOT NULL
  )
  SELECT e.bill,e.id,e.event,e.day,e.ts FROM events e
   WHERE NOT EXISTS (SELECT 1 FROM public.ledger_source_events s WHERE s.company_id=p_company AND s.source_type='fiscal_allocation'
                       AND s.source_id=e.id AND s.source_event=e.event)
$$;

-- One entry brings the VAT lost on a bill to its share of bill less credits. Nothing to move: the event is only marked as seen.
-- p_replay: the books are being caught up; the last event of the bill does the work.
CREATE FUNCTION app._cgi_post_credit_loss(p_bill uuid,p_source uuid,p_event text,p_day date,p_replay boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE b public.supplier_invoices; settled boolean; credit jsonb; lines jsonb:='[]'; row record; charge uuid; day date; start date;
BEGIN
  SELECT * INTO STRICT b FROM public.supplier_invoices WHERE id=p_bill;
  IF NOT EXISTS (SELECT 1 FROM app._cgi_credit_loss_events(b.company_id,p_bill) e WHERE (e.source_id,e.source_event)=(p_source,p_event)) THEN RETURN; END IF;
  IF p_replay THEN
    IF EXISTS (SELECT 1 FROM app._cgi_credit_loss_events(b.company_id,p_bill) e WHERE (e.source_id,e.source_event)<>(p_source,p_event)) THEN
      PERFORM app._ledger_skip(b.company_id,'fiscal_allocation',p_source,p_event,'zero'); RETURN;
    END IF;
  ELSE
    PERFORM app._ledger_skip(b.company_id,'fiscal_allocation',e.source_id,e.source_event,'zero')
      FROM app._cgi_credit_loss_events(b.company_id,p_bill) e WHERE (e.source_id,e.source_event)<>(p_source,p_event);
  END IF;
  SELECT s.books_start INTO start FROM public.ledger_settings s WHERE s.company_id=b.company_id;
  day:=greatest(p_day,start,app._ledger_vat_declared_through(b.company_id)+1,
    (SELECT max(c.invoice_date) FROM public.supplier_invoices c WHERE c.company_id=b.company_id AND c.corrects_id=p_bill AND c.kind='credit_note' AND c.status='confirmed'));
  settled:=b.total_centimes
    -coalesce((SELECT sum(c.total_centimes) FROM public.supplier_invoices c WHERE c.company_id=b.company_id AND c.corrects_id=p_bill AND c.kind='credit_note' AND c.status='confirmed'),0)
    -coalesce((SELECT sum(coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes)) FROM public.payment_allocations a
                WHERE a.company_id=b.company_id AND a.supplier_invoice_id=p_bill AND a.released_at IS NULL),0)<=0;
  BEGIN
    credit:=app._cgi_credit_lines(b.company_id,'out',p_bill,app._cgi_document_lines(b.company_id,'out',p_bill,b.total_centimes,coalesce(b.vat_centimes,0)));
  EXCEPTION WHEN raise_exception THEN
    -- A credit note not linked to the lines: its share cannot be read, the next payment asks for the link.
    PERFORM app._ledger_skip(b.company_id,'fiscal_allocation',p_source,p_event,'zero'); RETURN;
  END;
  charge:=(app._ledger_rule(b.company_id,'vat_lost_charge')).account_id;
  FOR row IN
    WITH net AS (
      SELECT x.rate_bp,coalesce(x.assets,false) AS assets,sum(x.vat)::bigint AS vat
        FROM jsonb_to_recordset(credit) x(rate_bp int,assets boolean,vat bigint,excluded boolean)
       WHERE NOT coalesce(x.excluded,false) GROUP BY 1,2
    ), paid AS (
      SELECT x.rate_bp,x.assets,sum(x.vat)::bigint AS vat,sum(x.lost)::bigint AS lost
        FROM public.payment_allocations a CROSS JOIN LATERAL jsonb_to_recordset(a.fiscal_evidence->'lines') x(rate_bp int,assets boolean,vat bigint,lost bigint,excluded bigint)
       WHERE a.company_id=b.company_id AND a.supplier_invoice_id=p_bill AND a.released_at IS NULL AND x.excluded=0
         AND (a.fiscal_evidence->>'applied_on')::date>=start GROUP BY 1,2
    ), due AS (
      SELECT acc.id AS account_id,p.rate_bp,sum(app._cgi_credit_lost(p.lost,p.vat,app._cgi_credit_cap(p.vat,coalesce(n.vat,0),settled)))::bigint AS lost
        FROM paid p LEFT JOIN net n ON n.rate_bp IS NOT DISTINCT FROM p.rate_bp AND n.assets=p.assets
        CROSS JOIN LATERAL (
          -- the account the bill's own entry debited, as in app._cgi_ledger_lines
          SELECT l.account_id AS id FROM public.ledger_entries e JOIN public.ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id)
            JOIN public.ledger_accounts ac ON (ac.company_id,ac.id)=(l.company_id,l.account_id)
           WHERE e.company_id=b.company_id AND e.source_id=p_bill AND e.source_type='supplier_invoice' AND e.source_event='confirm'
             AND l.vat_rate_bp IS NOT DISTINCT FROM p.rate_bp AND l.debit_centimes>0 AND ac.code LIKE '34%'
             AND (ac.code LIKE '34551%' OR l.account_id=(app._ledger_rule(b.company_id,'vat_deductible_assets',NULL,NULL,p.rate_bp)).account_id)=p.assets
           ORDER BY l.line_no LIMIT 1) acc
       GROUP BY 1,2
    ), booked AS (
      SELECT l.account_id,l.vat_rate_bp AS rate_bp,sum(l.credit_centimes-l.debit_centimes)::bigint AS lost
        FROM public.ledger_entries e JOIN public.ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id)
       WHERE e.company_id=b.company_id AND e.source_type='fiscal_allocation' AND l.vat_rate_bp IS NOT NULL
         AND l.label='TVA non déductible art. 106-II' AND e.source_id IN (
           SELECT a.id FROM public.payment_allocations a WHERE a.company_id=b.company_id AND a.supplier_invoice_id=p_bill
           UNION ALL SELECT c.id FROM public.supplier_invoices c WHERE c.company_id=b.company_id AND c.corrects_id=p_bill)
       GROUP BY 1,2
    )
    SELECT coalesce(d.account_id,k.account_id) AS account_id,coalesce(d.rate_bp,k.rate_bp) AS rate_bp,coalesce(d.lost,0)-coalesce(k.lost,0) AS amount
      FROM due d FULL JOIN booked k ON (k.account_id,k.rate_bp)=(d.account_id,d.rate_bp)
     WHERE coalesce(d.lost,0)<>coalesce(k.lost,0)
  LOOP
    lines:=lines||jsonb_build_array(
      jsonb_build_object('account_id',charge,'debit',greatest(row.amount,0),'credit',greatest(-row.amount,0),'label','TVA non déductible art. 106-II'),
      jsonb_build_object('account_id',row.account_id,'debit',greatest(-row.amount,0),'credit',greatest(row.amount,0),'vat_rate_bp',row.rate_bp,'label','TVA non déductible art. 106-II'));
  END LOOP;
  PERFORM app._ledger_post(b.company_id,'OD',day,day,'auto','fiscal_allocation',p_source,p_event,'Régularisation de TVA après avoir',lines,'slide');
END $$;

CREATE OR REPLACE FUNCTION app._cgi_post_allocation(p_id uuid,p_event text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE shaped jsonb; company uuid; bill uuid; day date;
BEGIN
 IF p_event LIKE '%:credit' THEN
   -- The books being caught up (app._ledger_event_post).
   SELECT coalesce(a.supplier_invoice_id,c.corrects_id) INTO STRICT bill FROM (SELECT p_id AS id) x
     LEFT JOIN public.payment_allocations a ON a.id=x.id LEFT JOIN public.supplier_invoices c ON c.id=x.id;
   SELECT company_id INTO STRICT company FROM public.supplier_invoices WHERE id=bill;
   SELECT e.day INTO day FROM app._cgi_credit_loss_events(company,bill) e WHERE (e.source_id,e.source_event)=(p_id,p_event);
   IF FOUND THEN PERFORM app._cgi_post_credit_loss(bill,p_id,p_event,day,true); END IF;
   RETURN;
 END IF;
 shaped:=app._cgi_ledger_lines(p_id,p_event);
 SELECT company_id INTO STRICT company FROM public.payment_allocations WHERE id=p_id;
 PERFORM app._ledger_post(company,'OD',(shaped->>'date')::date,(shaped->>'doc_date')::date,'auto','fiscal_allocation',
 p_id,p_event,shaped->>'label',shaped->'lines','refuse');
END $$;

CREATE FUNCTION app.tg_cgi_credit_loss() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
BEGIN
  IF (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM 'confirmed')
     AND coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id=NEW.company_id FOR SHARE),false) THEN
    PERFORM app._cgi_post_credit_loss(NEW.corrects_id,NEW.id,'confirm:credit',NEW.invoice_date,false);
  END IF;
  RETURN NULL;
END $$;
-- After "ledger_post": the credit's own entry first.
CREATE TRIGGER ledger_post_credit_loss AFTER INSERT OR UPDATE OF status ON public.supplier_invoices FOR EACH ROW
  WHEN (NEW.kind='credit_note' AND NEW.status='confirmed' AND NEW.corrects_id IS NOT NULL) EXECUTE FUNCTION app.tg_cgi_credit_loss();

-- What was withheld on a supplier bill beyond the VAT it still has after its credit notes, whatever is left to pay.
-- 0: nothing to say, or payments withheld at different rates.
CREATE FUNCTION app.bill_withheld_excess(p_bill uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
  WITH bill AS (
    SELECT b.company_id,b.id,coalesce(b.vat_centimes,0)-sum(coalesce(c.vat_centimes,0)) AS vat
      FROM public.supplier_invoices b JOIN public.supplier_invoices c ON (c.company_id,c.corrects_id)=(b.company_id,b.id) AND c.kind='credit_note' AND c.status='confirmed'
     WHERE b.company_id=app.current_company_id() AND b.id=p_bill AND b.kind='invoice' AND b.status='confirmed' AND app.has_permission('supplier_payments.view')
     GROUP BY 1,2
  ), taken AS (
    SELECT sum((a.fiscal_evidence->>'ras')::bigint) AS ras,min((a.fiscal_evidence->>'ras_bp')::integer) AS bp,max((a.fiscal_evidence->>'ras_bp')::integer) AS top
      FROM bill b JOIN public.payment_allocations a ON (a.company_id,a.supplier_invoice_id)=(b.company_id,b.id)
     WHERE a.released_at IS NULL AND (a.fiscal_evidence->>'ras')::bigint>0
  )
  SELECT coalesce((SELECT greatest(0,t.ras-round(b.vat*t.bp/10000))::bigint FROM bill b,taken t WHERE t.bp=t.top),0)
$$;

DO $patch$
DECLARE body text; cur text; n integer; r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app.tg_cgi_allocation()',1,
     $o$  result:=app._cgi_replay(p,doc,slot,NEW.id,terms,lines,credit,gross);$o$,
     $n$  terms:=app._cgi_credit_terms(terms,lines,credit);  -- 1615
  result:=app._cgi_replay(p,doc,slot,NEW.id,terms,lines,credit,gross);$n$),
    ('app.withholding_advice(text,uuid,date,bigint,bigint,uuid)',1,
     $o$  credit:=app._cgi_credit_lines(company,p_direction,p_doc,lines);
$o$,
     $n$  credit:=app._cgi_credit_lines(company,p_direction,p_doc,lines);
  terms:=app._cgi_credit_terms(terms,lines,credit);  -- 1615
$n$),
    ('app._cgi_ledger_lines(uuid,text)',1,
     $o$ SELECT * INTO STRICT a FROM public.payment_allocations WHERE id=p_id;$o$,
     $n$ -- 1615: VAT accounts only, nothing for the partner balances carried in.
 IF p_event LIKE '%:credit' THEN RETURN jsonb_build_object('lines','[]'::jsonb); END IF;
 SELECT * INTO STRICT a FROM public.payment_allocations WHERE id=p_id;$n$),
    ('app.tg_cgi_post_allocation()',1,
     $o$ END IF;
 RETURN NEW;
END $o$,
     $n$ END IF;
 IF NEW.direction='out' AND coalesce(live,false) THEN  -- 1615
   PERFORM app._cgi_post_credit_loss(NEW.supplier_invoice_id,NEW.id,event||':credit',
     CASE WHEN TG_OP='INSERT' THEN (f->>'applied_on')::date ELSE NEW.released_on END,false);
 END IF;
 RETURN NEW;
END $n$),
    ('app._ledger_pending_events(uuid)',1,
     $o$        SELECT 'cash_movement', m.id, 'move', m.occurred_on, 0, m.created_at, m.seq
$o$,
     $n$        SELECT 'fiscal_allocation', cl.source_id, cl.source_event, cl.day, 2, cl.ts, 0  -- 1615
          FROM app._cgi_credit_loss_events(p_company) cl
        UNION ALL
        SELECT 'cash_movement', m.id, 'move', m.occurred_on, 0, m.created_at, m.seq
$n$),
    ('app._ledger_vat_deduction_items(uuid,integer,integer,text)',1,
     $o$             nullif(concat_ws(',', y.flag,
$o$,
     $n$             nullif(concat_ws(',', y.flag, CASE WHEN y.kind = 'bill' AND y.pay IS NULL THEN 'credit_note' END,  -- 1615
$n$)
  ) x(fn,times,old,new) LOOP
    body:=pg_get_functiondef(r.fn::regprocedure);
    n:=(length(body)-length(replace(body,r.old,'')))/length(r.old);
    IF n<>r.times THEN RAISE EXCEPTION '1615: the text to replace in % is there % times, not %',r.fn,n,r.times; END IF;
    EXECUTE replace(body,r.old,r.new);
  END LOOP;
END $patch$;

DO $own$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app._cgi_credit_terms(jsonb,jsonb,jsonb)'::regprocedure,
    'app._cgi_credit_cap(bigint,bigint,boolean)'::regprocedure,
    'app._cgi_credit_lost(bigint,bigint,bigint)'::regprocedure,
    'app._cgi_credit_prorata(jsonb,bigint,bigint)'::regprocedure,
    'app._cgi_credit_loss_events(uuid,uuid)'::regprocedure,
    'app._cgi_post_credit_loss(uuid,uuid,text,date,boolean)'::regprocedure,
    'app.tg_cgi_credit_loss()'::regprocedure,
    'app.bill_withheld_excess(uuid)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner',sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,app_user',sig);
  END LOOP;
END $own$;
GRANT EXECUTE ON FUNCTION app.bill_withheld_excess(uuid) TO app_user;

-- The books already on: the entry of each bill with a credit note, once, by the rule above (never in a declared or
-- locked month). Books paused or not started: app._ledger_replay does it when they are turned on.
DO $catchup$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT ON (s.company_id,e.bill) s.company_id,e.bill,e.source_id,e.source_event,e.day
             FROM public.ledger_settings s CROSS JOIN LATERAL app._cgi_credit_loss_events(s.company_id) e
            WHERE s.live ORDER BY s.company_id,e.bill,e.day DESC,e.ts DESC,e.source_id LOOP
    PERFORM app._cgi_post_credit_loss(r.bill,r.source_id,r.source_event,r.day,false);
  END LOOP;
END $catchup$;
  $ddl$;
END $migration$;

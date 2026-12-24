-- 1618 Follow-up of the VAT and payment releases, and the timed clean-up of the bin (REVIEW STOP: money; permanent deletion).
--
-- 1. app.purge_drive: a locked document is never erased by the timed clean-up (same rule as drive_delete_permanently, 1617).
-- 2. app._ledger_vat_ded_state: the payments that settle a bill deduct exactly its VAT and its base, per rate, in whatever
--    order they were typed. The centime of rounding goes on the last payment. What was declared stays as declared.
-- 3. Notes « à recalculer »: only when entering the payment again would give something else than rounding, and taken away
--    when the settlement they speak of is undone or is right again.
-- 4. A customer's withholding beyond what the invoice still allows after a credit note can be recorded as it was paid,
--    with its certificate; app.invoice_withheld_excess says how much is in excess.
-- 5. Supplier cash paid under a documented exception does not count towards the cash limit in the finance alerts and letter.
--
-- Patched in place, from: purge_drive 0101, _ledger_vat_ded_state and _cgi_replay 1615, _cgi_check_later_cash,
-- tg_cgi_check_allocation, tg_cgi_release_day and tg_cgi_check_cash 0328/1613/1614, tg_cgi_allocation 1615,
-- _ledger_vat_cash_over 0314, finance._run_alert_rules 0709. Restated: _cgi_result_changed 1615.
-- Guarded on 0332 as in 1613 to 1616, and on 0324 and 0331, for the upgrade tests that apply the later migrations first.
DO $patch$
DECLARE body text; old text:=$o$       WHERE NOT app._drive_doc_keep(d.company_id, d.linked_type, d.linked_id)$o$;
BEGIN
  SELECT pg_get_functiondef('app.purge_drive(boolean,timestamptz)'::regprocedure) INTO body;
  IF (length(body)-length(replace(body,old,'')))/length(old)<>1 THEN RAISE EXCEPTION '1618: purge_drive is not the version expected'; END IF;
  EXECUTE replace(body,old,old||E'\n'||$n$         AND NOT d.locked  -- 1618$n$);
END $patch$;

DO $migration$
BEGIN
  IF (SELECT count(*) FROM public.schema_migrations WHERE version IN ('0324', '0331', '0332')) < 3 THEN RETURN; END IF;
  EXECUTE $ddl$
-- Two settlements of the same lines that differ by rounding only: the cash loss is the same to the centime.
CREATE FUNCTION app._cgi_same_lines(a jsonb,b jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_array_length(a)=jsonb_array_length(b) AND NOT EXISTS (
    SELECT FROM jsonb_array_elements(a) WITH ORDINALITY x(l,n) JOIN jsonb_array_elements(b) WITH ORDINALITY y(l,n) USING (n)
     WHERE (x.l->'id',x.l->'lost',x.l->'reintegration_ht') IS DISTINCT FROM (y.l->'id',y.l->'lost',y.l->'reintegration_ht')
        OR EXISTS (SELECT FROM unnest(ARRAY['ht','vat','recovered','excluded']) k
                    WHERE abs(coalesce((x.l->>k)::bigint,0)-coalesce((y.l->>k)::bigint,0))>2)),false)
$$;

CREATE OR REPLACE FUNCTION app._cgi_result_changed(frozen jsonb,prior jsonb,replayed jsonb,p_check_amounts boolean,p_check_due boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,app AS $$
  SELECT CASE WHEN replayed->>'status'='BLOCKED' THEN prior IS DISTINCT FROM replayed ELSE EXISTS (
    -- 1618: on a customer's payment only what was withheld is read; the VAT of a sale comes from the invoice.
    SELECT FROM jsonb_each(replayed) v
    WHERE (v.key IN ('eligible','ras_bp') OR (p_check_amounts AND v.key IN ('net','ras'))
           OR (p_check_amounts AND frozen->'terms'->>'direction' IS DISTINCT FROM 'in' AND v.key IN ('lost','reintegration_ht')))
      AND frozen ? v.key AND frozen->v.key IS DISTINCT FROM v.value AND prior->v.key IS DISTINCT FROM v.value)
    OR (p_check_amounts AND frozen->'terms'->>'direction' IS DISTINCT FROM 'in' AND frozen ? 'lines' AND replayed ? 'lines'
      AND NOT app._cgi_same_lines(frozen->'lines',replayed->'lines') AND NOT app._cgi_same_lines(prior->'lines',replayed->'lines'))
    OR (p_check_due AND frozen ? 'ras_due_bp'
      AND coalesce((replayed->>'ras_due_bp')::integer,0)<>coalesce((frozen->>'ras_due_bp')::integer,0)
      AND coalesce((replayed->>'ras_due_bp')::integer,0)<>coalesce((prior->>'ras_due_bp')::integer,0)) END
$$;

-- A cash expense cancelled: the later cash of the month has its limit back, the notes that no longer say anything go.
CREATE FUNCTION app._cgi_clear_cash_notes(p_company uuid,p_supplier uuid,p_day date) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,app,public AS $$
DECLARE r record; c public.payments;
BEGIN
  FOR r IN SELECT q AS payment,a AS allocation FROM public.payments q JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(q.company_id,q.id)
            WHERE q.company_id=p_company AND q.direction='out' AND q.supplier_id=p_supplier AND q.method='cash' AND a.released_at IS NULL
              AND q.paid_on>=p_day AND q.paid_on<date_trunc('month',p_day)+interval '1 month' LOOP
    PERFORM app._cgi_recheck_clear(r.payment,r.allocation,NULL,NULL);
  END LOOP;
  FOR r IN SELECT e.* FROM public.expenses e WHERE e.company_id=p_company AND e.supplier_id=p_supplier AND e.paid_from='cash' AND e.status='confirmed'
              AND e.cash_fiscal_evidence IS NOT NULL AND e.expense_date>=p_day AND e.expense_date<date_trunc('month',p_day)+interval '1 month' LOOP
    c.company_id:=p_company; c.supplier_id:=p_supplier; c.id:=r.id; c.paid_on:=r.expense_date;
    c.cash_fiscal_order:=coalesce(r.cash_fiscal_order,(r.cash_fiscal_evidence->>'order')::bigint);
    IF app._cgi_cash_eligible(r.total_centimes,app._cgi_cash_history(c,0,c.id))=(r.cash_fiscal_evidence->>'eligible')::bigint THEN
      UPDATE public.record_notes SET deleted_at=now(),deleted_by=coalesce(app.current_user_id(),author_user_id)
        WHERE company_id=p_company AND record_type='expense' AND record_id=r.id AND deleted_at IS NULL AND body LIKE 'Dépense à recalculer : %';
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION app.tg_cgi_expense_cancelled() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
BEGIN
  PERFORM app._cgi_clear_cash_notes(NEW.company_id,NEW.supplier_id,NEW.expense_date);
  UPDATE public.record_notes SET deleted_at=now(),deleted_by=coalesce(app.current_user_id(),author_user_id)
    WHERE company_id=NEW.company_id AND record_type='expense' AND record_id=NEW.id AND deleted_at IS NULL AND body LIKE 'Dépense à recalculer : %';
  RETURN NULL;
END $$;
CREATE TRIGGER cgi_expense_cancelled AFTER UPDATE OF status ON public.expenses FOR EACH ROW
  WHEN (OLD.status='confirmed' AND NEW.status='cancelled' AND NEW.paid_from='cash' AND NEW.supplier_id IS NOT NULL) EXECUTE FUNCTION app.tg_cgi_expense_cancelled();

-- The part of a payment that counts towards the cash limit: not what was settled under a documented exception.
CREATE FUNCTION app._cgi_counted_cash(p_company uuid,p_payment uuid,p_amount bigint) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
  SELECT greatest(0,p_amount-coalesce((SELECT sum(a.amount_centimes) FROM public.payment_allocations a
    WHERE a.company_id=p_company AND a.payment_id=p_payment AND a.released_at IS NULL
      AND a.fiscal_evidence->'terms'->>'method'='cash' AND a.fiscal_evidence->>'cash_counted'='false'),0))::bigint
$$;

-- What a customer withheld beyond the VAT the invoice still has after its credit notes: exact when every payment had the
-- same rate, else the least of it.
CREATE FUNCTION app.invoice_withheld_excess(p_invoice uuid,OUT excess_centimes bigint,OUT least_centimes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
  WITH inv AS (
    SELECT i.company_id,i.id,i.vat_centimes-sum(c.vat_centimes) AS vat
      FROM public.invoices i JOIN public.invoices c ON (c.company_id,c.corrects_invoice_id)=(i.company_id,i.id) AND c.kind='credit_note' AND c.status='posted'
     WHERE i.company_id=app.current_company_id() AND i.id=p_invoice AND i.kind='invoice' AND i.status='posted' AND app.has_permission('payments.view')
     GROUP BY 1,2
  ), taken AS (
    SELECT sum((a.fiscal_evidence->>'ras')::bigint) AS ras,min((a.fiscal_evidence->>'ras_bp')::integer) AS bp,max((a.fiscal_evidence->>'ras_bp')::integer) AS top
      FROM inv i JOIN public.payment_allocations a ON (a.company_id,a.invoice_id)=(i.company_id,i.id)
     WHERE a.released_at IS NULL AND (a.fiscal_evidence->>'ras')::bigint>0
  )
  SELECT CASE WHEN t.bp=t.top THEN greatest(0,t.ras-round(i.vat*t.bp/10000))::bigint ELSE 0 END,
         CASE WHEN t.bp<t.top THEN greatest(0,t.ras-i.vat)::bigint ELSE 0 END FROM taken t LEFT JOIN inv i ON true
$$;

DO $patch$
DECLARE r record; body text; n integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- 2. One centime between payments typed out of order.
    ('app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[])',1,
     $o$        WHERE k.rate::text::integer=r.r_rate AND (r.basis->2->>(k.n::int-1))::boolean=r.r_assets) b
 )
$o$,
     $n$        WHERE k.rate::text::integer=r.r_rate AND (r.basis->2->>(k.n::int-1))::boolean=r.r_assets) b
 ), sums AS (
   -- 1618: the other bills. Each payment keeps the shares of the moment it was typed: in another order than their dates,
   -- their rounding does not always add up to the bill. The last payment takes the centimes.
   SELECT c.r_doc,c.r_rate,c.r_assets,sum(c.base)::bigint AS base,sum(c.vat)::bigint AS vat,(array_agg(c.bill_basis))[1] AS basis
     FROM counted c WHERE c.r_kind='bill' AND NOT EXISTS (SELECT 1 FROM credited d WHERE d.doc=c.r_doc)
    GROUP BY 1,2,3 HAVING count(*)>1
 ), whole AS (
   SELECT q.r_doc,sum(coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes))>=max(q.total) AS settled,
     2*sum(coalesce(jsonb_array_length(a.fiscal_evidence->'lines'),1)) AS most
     FROM (SELECT DISTINCT c.r_doc,c.aid,c.frozen,(c.bill_basis->>0)::bigint AS total FROM counted c
            WHERE c.r_kind='bill' AND c.r_doc IN (SELECT s.r_doc FROM sums s)) q
     JOIN public.payment_allocations a ON (a.company_id,a.id)=(p_company,q.aid)
    GROUP BY 1 HAVING bool_or(q.frozen IS NOT NULL AND a.fiscal_evidence IS NOT NULL)
 ), evened AS (
   SELECT DISTINCT ON (c.r_doc,c.r_rate,c.r_assets) c.aid,c.r_rate,c.r_assets,x.base,x.vat
     FROM sums s JOIN whole w ON w.r_doc=s.r_doc
     CROSS JOIN LATERAL (
       SELECT app._cgi_credit_cap(s.base,(s.basis->3->>(k.n::int-1))::bigint,w.settled)-s.base AS base,
              app._cgi_credit_cap(s.vat,(s.basis->4->>(k.n::int-1))::bigint,w.settled)-s.vat AS vat
         FROM jsonb_array_elements(s.basis->1) WITH ORDINALITY k(rate,n)
        WHERE k.rate::text::integer=s.r_rate AND (s.basis->2->>(k.n::int-1))::boolean=s.r_assets) x
     JOIN counted c ON c.r_kind='bill' AND (c.r_doc,c.r_rate,c.r_assets)=(s.r_doc,s.r_rate,s.r_assets)
     JOIN public.payments p ON (p.company_id,p.id)=(p_company,c.r_pay)
    -- More than rounding is something else: left as it is.
    WHERE (x.base,x.vat)<>(0,0) AND abs(x.base)<=w.most AND abs(x.vat)<=w.most
      AND c.vat-c.lost+x.vat>=0 AND c.base+x.base>=0
      AND EXISTS (SELECT 1 FROM public.ledger_source_events v WHERE v.company_id=p_company AND v.source_type='supplier_invoice'
                   AND v.source_id=s.r_doc AND v.source_event='confirm' AND v.entry_id IS NOT NULL)
    ORDER BY c.r_doc,c.r_rate,c.r_assets,c.r_eff DESC,p.paid_on DESC,p.number DESC,c.aid DESC
 )
$n$),
    ('app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[])',1,
     $o$ SELECT c.r_kind,c.r_doc,c.r_pay,c.r_eff,c.r_rate,c.r_assets,c.base,c.vat,c.lost,c.r_prorata,c.r_excluded,c.r_flag,
   c.aid,c.first_end,c.model_base,c.model_vat,c.model_lost,c.bill_basis,c.cash_excess FROM counted c
$o$,
     $n$ SELECT c.r_kind,c.r_doc,c.r_pay,c.r_eff,c.r_rate,c.r_assets,c.base+coalesce(e.base,0),c.vat+coalesce(e.vat,0),c.lost,c.r_prorata,c.r_excluded,c.r_flag,
   c.aid,c.first_end,c.model_base,c.model_vat,c.model_lost,c.bill_basis,c.cash_excess
   FROM counted c LEFT JOIN evened e ON (e.aid,e.r_rate,e.r_assets)=(c.aid,c.r_rate,c.r_assets)
$n$),
    -- 3. Notes.
    ('app.tg_cgi_check_allocation()',1,
     $o$        PERFORM app._cgi_recheck_note(p.company_id,p.id,'recorded',(later.payment).id,(later.allocation).id);
      END IF;
    END IF;
$o$,
     $n$        PERFORM app._cgi_recheck_note(p.company_id,p.id,'recorded',(later.payment).id,(later.allocation).id);
      END IF;
    ELSE PERFORM app._cgi_recheck_clear(later.payment,later.allocation,NULL,NULL);  -- 1618
    END IF;
$n$),
    ('app._cgi_check_later_cash(public.payments,bigint,uuid,uuid)',1,$o$    ELSIF event<>'recorded' THEN$o$,$n$    ELSE$n$),
    ('app._cgi_check_later_cash(public.payments,bigint,uuid,uuid)',1,$o$    ELSIF event<>'recorded' AND app._cgi_cash_eligible($o$,$n$    ELSIF app._cgi_cash_eligible($n$),
    ('app.tg_cgi_release_day()',1,
     $o$    IF OLD.fiscal_evidence IS NOT NULL THEN
$o$,
     $n$    -- 1618: a settlement undone has nothing left to calculate again.
    UPDATE public.record_notes SET deleted_at=now(),deleted_by=coalesce(app.current_user_id(),author_user_id)
      WHERE company_id=OLD.company_id AND cgi_recheck_allocation_id=OLD.id AND deleted_at IS NULL;
    IF OLD.fiscal_evidence IS NOT NULL THEN
$n$),
    -- 4. What the customer really withheld.
    ('app._cgi_replay(public.payments,uuid,bigint,uuid,jsonb,jsonb,jsonb,bigint,uuid,uuid)',1,
     $o$  RETURN app._cgi_settlement(p_lines,p_terms,history,p_gross);$o$,
     $n$  history:=app._cgi_settlement(p_lines,p_terms,history,p_gross);
  -- 1618: a withholding beyond what the document still allows is kept as the customer made it.
  IF p_terms ? 'ras_declared' AND history->>'status'='ACCEPTED' THEN
    history:=history||jsonb_build_object('ras',p_terms->'ras_declared','net',p_gross-(p_terms->>'ras_declared')::bigint);
  END IF;
  RETURN history;$n$),
    ('app.tg_cgi_allocation()',1,
     $o$  cited:=nullif(btrim(evidence->>'certificate_ref'),'');
$o$,
     $n$  -- 1618: more than all the invoice still allows after its credit notes is not a slip on this amount: the customer did it.
  IF p.direction='in' AND terms->>'credit_rule'='2' AND (result->>'ras_bp')::integer>0 AND gross-NEW.amount_centimes>(result->>'ras')::bigint
     AND gross-NEW.amount_centimes>(app._cgi_replay(p,doc,slot,NEW.id,terms,lines,credit,app._document_open('in',doc))->>'ras')::bigint THEN
    terms:=terms||jsonb_build_object('ras_declared',gross-NEW.amount_centimes);
    result:=app._cgi_replay(p,doc,slot,NEW.id,terms,lines,credit,gross);
  END IF;
  cited:=nullif(btrim(evidence->>'certificate_ref'),'');
$n$),
    -- 5. Documented cash.
    ('app._ledger_vat_cash_over(uuid,uuid,date,timestamptz,uuid,bigint,date)',1,
     $o$      RETURN 0;
    END IF;
$o$,
     $n$      RETURN 0;
    END IF;
    p_amount := app._cgi_counted_cash(p_company, p_id, p_amount);  -- 1618
$n$),
    ('app._ledger_vat_cash_over(uuid,uuid,date,timestamptz,uuid,bigint,date)',1,
     $o$p.id, p.amount_centimes AS amt$o$,$n$p.id, app._cgi_counted_cash(p.company_id, p.id, p.amount_centimes) AS amt$n$),
    ('finance._run_alert_rules(uuid,date,timestamptz)',2,
     $o$p.id AS doc_id, p.amount_centimes AS amt,$o$,$n$p.id AS doc_id, app._cgi_counted_cash(p.company_id, p.id, p.amount_centimes) AS amt,$n$)
  ) v(fn,times,old,new) LOOP
    SELECT pg_get_functiondef(r.fn::regprocedure) INTO body;
    n:=(length(body)-length(replace(body,r.old,'')))/length(r.old);
    IF n<>r.times THEN RAISE EXCEPTION '1618: % is not the version expected (% for %)',r.fn,n,left(r.old,60); END IF;
    EXECUTE replace(body,r.old,r.new);
  END LOOP;
END $patch$;

DO $own$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app._cgi_same_lines(jsonb,jsonb)'::regprocedure,
    'app._cgi_result_changed(jsonb,jsonb,jsonb,boolean,boolean)'::regprocedure,
    'app._cgi_clear_cash_notes(uuid,uuid,date)'::regprocedure,
    'app.tg_cgi_expense_cancelled()'::regprocedure,
    'app._cgi_counted_cash(uuid,uuid,bigint)'::regprocedure,
    'app.invoice_withheld_excess(uuid)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner',sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,app_user',sig);
  END LOOP;
END $own$;
GRANT EXECUTE ON FUNCTION app.invoice_withheld_excess(uuid) TO app_user;

-- The notes already there, under the same rule. A row that cannot be read keeps its note.
DO $notes$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT a.id,a.released_at IS NOT NULL AS undone,a AS allocation,p AS payment FROM public.record_notes n
             JOIN public.payment_allocations a ON (a.company_id,a.id)=(n.company_id,n.cgi_recheck_allocation_id)
             JOIN public.payments p ON (p.company_id,p.id)=(a.company_id,a.payment_id)
            WHERE n.deleted_at IS NULL LOOP
    BEGIN
      IF r.undone THEN
        UPDATE public.record_notes SET deleted_at=now(),deleted_by=author_user_id WHERE cgi_recheck_allocation_id=r.id AND deleted_at IS NULL;
      ELSE PERFORM app._cgi_recheck_clear(r.payment,r.allocation,NULL,NULL);
      END IF;
    EXCEPTION WHEN OTHERS THEN RAISE NOTICE '1618: note of % kept (%)',r.id,SQLERRM;
    END;
  END LOOP;
END $notes$;
  $ddl$;
END $migration$;

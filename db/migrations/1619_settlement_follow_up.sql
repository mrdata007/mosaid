-- 1619 Follow-up of the VAT and payment releases, and the timed clean-up of the bin (REVIEW STOP: money; permanent deletion).
--
-- 1. app.purge_drive: a locked document of the bin is not erased by the timed clean-up (same rule as drive_delete_permanently,
--    1617). Identity documents keep the periods they have, locked or not.
-- 2. app._ledger_vat_ded_state: the payments that settle a bill deduct exactly its VAT and its base, per rate, in whatever
--    order they were typed. The centime of rounding goes on the last payment. What was declared stays as declared.
-- 3. Notes « à recalculer »: on a customer's payment only when what he withheld would change (the VAT of a sale comes from the
--    invoice), and taken away when the settlement they speak of is undone or is right again.
-- 4. A customer's withholding beyond what the invoice still allows after a credit note can be recorded as it was paid,
--    with its certificate, up to the rate on the VAT of the invoice; app.invoice_withheld_excess says how much is in excess.
--    app._ledger_vat_sales: an invoice never counts more VAT collected than it has left after its credit notes; the
--    withheld amount stays whole on its own line. Declared returns stay as they are: a difference comes in the next one.
-- 5. Supplier cash paid under a documented exception does not count towards the cash limit in the finance alerts and letter.
--
-- Patched in place, from: purge_drive 0101, _ledger_vat_ded_state and _cgi_replay 1615, _cgi_check_later_cash,
-- tg_cgi_check_allocation, tg_cgi_release_day and tg_cgi_check_cash 0328/1613/1614, tg_cgi_allocation 1615,
-- _ledger_vat_cash_over 0314, _ledger_vat_sales 1601, finance._run_alert_rules 0709. Restated: _cgi_result_changed 1615.
-- Guarded on 0332 as in 1613 to 1616, and on 0324 and 0331, for the upgrade tests that apply the later migrations first.
DO $patch$
DECLARE body text; old text:=$o$       WHERE NOT app._drive_doc_keep(d.company_id, d.linked_type, d.linked_id)$o$;
BEGIN
  SELECT pg_get_functiondef('app.purge_drive(boolean,timestamptz)'::regprocedure) INTO body;
  IF (length(body)-length(replace(body,old,'')))/length(old)<>1 THEN RAISE EXCEPTION '1619: purge_drive is not the version expected'; END IF;
  EXECUTE replace(body,old,old||E'\n'||$n$         -- 1619: a lock keeps a document of the bin; the identity document of a worker or of a proposal follows its own period.
         AND NOT (d.locked AND x.reason = 'bin' AND NOT EXISTS (SELECT 1 FROM public.worker_proposals w WHERE w.company_id = d.company_id AND w.id_document_id = d.id)
                  AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = d.company_id AND e.id_document_id = d.id))$n$);
END $patch$;

DO $migration$
BEGIN
  IF (SELECT count(*) FROM public.schema_migrations WHERE version IN ('0324', '0331', '0332')) < 3 THEN RETURN; END IF;
  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app._cgi_result_changed(frozen jsonb,prior jsonb,replayed jsonb,p_check_amounts boolean,p_check_due boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN replayed->>'status'='BLOCKED' THEN prior IS DISTINCT FROM replayed ELSE EXISTS (
    -- 1619: on a customer's payment only what was withheld is read; the VAT of a sale comes from the invoice.
    SELECT FROM jsonb_each(replayed) v
    WHERE (v.key IN ('eligible','ras_bp') OR (p_check_amounts AND v.key IN ('net','ras'))
           OR (p_check_amounts AND frozen->'terms'->>'direction' IS DISTINCT FROM 'in' AND v.key IN ('vat','recovered','lost','excluded','reintegration_ht','lines')))
      AND frozen ? v.key AND frozen->v.key IS DISTINCT FROM v.value AND prior->v.key IS DISTINCT FROM v.value)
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
 ), whole AS (
   -- 1619: the bills without a credit note. Each payment keeps the shares of the moment it was typed: in another order than
   -- their dates, their rounding does not always add up to the bill. The last payment takes the centimes. One pass, no join of
   -- one list with another; the evidence is read again only where the sums differ from the bill.
   SELECT c.*,(sum(c.base) OVER k)::bigint AS all_base,(sum(c.vat) OVER k)::bigint AS all_vat,count(*) OVER k AS parts,
     row_number() OVER (k ORDER BY c.r_eff DESC,c.aid DESC) AS place,array_agg(c.aid) OVER d AS aids,
     c.r_kind='bill' AND c.r_doc NOT IN (SELECT d.doc FROM credited d) AS plain
     FROM counted c WINDOW d AS (PARTITION BY c.r_kind,c.r_doc),k AS (PARTITION BY c.r_kind,c.r_doc,c.r_rate,c.r_assets)
 )
$n$),
    ('app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[])',1,
     $o$ SELECT c.r_kind,c.r_doc,c.r_pay,c.r_eff,c.r_rate,c.r_assets,c.base,c.vat,c.lost,c.r_prorata,c.r_excluded,c.r_flag,
   c.aid,c.first_end,c.model_base,c.model_vat,c.model_lost,c.bill_basis,c.cash_excess FROM counted c
$o$,
     $n$ SELECT c.r_kind,c.r_doc,c.r_pay,c.r_eff,c.r_rate,c.r_assets,c.base+coalesce(e.base,0),c.vat+coalesce(e.vat,0),c.lost,c.r_prorata,c.r_excluded,c.r_flag,
   c.aid,c.first_end,c.model_base,c.model_vat,c.model_lost,c.bill_basis,c.cash_excess
   FROM whole c LEFT JOIN LATERAL (
     SELECT x.base,x.vat FROM (
       SELECT (c.bill_basis->3->>(k.n::int-1))::bigint AS base,(c.bill_basis->4->>(k.n::int-1))::bigint AS vat
         FROM jsonb_array_elements(c.bill_basis->1) WITH ORDINALITY k(rate,n)
        WHERE c.plain AND c.place=1 AND c.parts>1
          AND k.rate::text::integer=c.r_rate AND (c.bill_basis->2->>(k.n::int-1))::boolean=c.r_assets) b
     CROSS JOIN LATERAL (
       SELECT sum(coalesce(f.gross,a.amount_centimes))>=(c.bill_basis->>0)::bigint AS settled,2*sum(coalesce(jsonb_array_length(f.lines),1)) AS most,
         bool_or(a.fiscal_evidence IS NOT NULL AND NOT coalesce(f.preserve_filed_split,false)) AS own
         FROM public.payment_allocations a LEFT JOIN LATERAL jsonb_to_record(a.fiscal_evidence) f(gross bigint,lines jsonb,preserve_filed_split boolean) ON true
        WHERE a.company_id=p_company AND a.id=ANY(c.aids)) z
     CROSS JOIN LATERAL (SELECT app._cgi_credit_cap(c.all_base,b.base,z.settled)-c.all_base AS base,app._cgi_credit_cap(c.all_vat,b.vat,z.settled)-c.all_vat AS vat) x
      -- More than rounding is something else: left as it is.
      WHERE (b.base,b.vat)<>(c.all_base,c.all_vat) AND z.own
        AND (x.base,x.vat)<>(0,0) AND abs(x.base)<=z.most AND abs(x.vat)<=z.most AND c.vat-c.lost+x.vat>=0 AND c.base+x.base>=0
        AND EXISTS (SELECT 1 FROM public.ledger_source_events v WHERE v.company_id=p_company AND v.source_type='supplier_invoice'
                     AND v.source_id=c.r_doc AND v.source_event='confirm' AND v.entry_id IS NOT NULL)
   ) e ON true
$n$),
    -- The sales return: what is withheld counts as collected up to the VAT the invoice has left after its credit notes; an
    -- invoice its withholding covers whole is settled like any other.
    ('app._ledger_vat_sales(uuid,date)',1,
     $o$FROM s2 q WHERE q.t - q.rs > 0
$o$,
     $n$FROM s2 q WHERE q.t - q.rs > 0 OR (q.t > 0 AND q.wh_n > 0)  -- 1619
$n$),
    ('app._ledger_vat_sales(uuid,date)',1,
     $o$    SELECT 'withheld_collected'::text, 0, 0::bigint, sum(w.amount_centimes)::bigint, NULL::text
      FROM public.ledger_vat_withholdings w
      JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
      JOIN cfg c ON i.invoice_date >= c.f AND i.invoice_date < c.t AND c.vat_regime = 'encaissement'
     WHERE w.company_id = p_company AND w.withheld_on >= v_b AND w.withheld_on <= p_as_of
       AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
    HAVING sum(w.amount_centimes) > 0
$o$,
     $n$    SELECT 'withheld_collected'::text, 0, 0::bigint, sum(g.amount)::bigint, NULL::text FROM (  -- 1619: per invoice
    SELECT least(sum(w.amount_centimes), CASE WHEN max(s.v) IS NOT NULL THEN greatest(max(s.v), 0) END) AS amount
      FROM public.ledger_vat_withholdings w
      LEFT JOIN s2 s ON s.id = w.invoice_id AND s.kind = 'invoice'
      JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
      JOIN cfg c ON i.invoice_date >= c.f AND i.invoice_date < c.t AND c.vat_regime = 'encaissement'
     WHERE w.company_id = p_company AND w.withheld_on >= v_b AND w.withheld_on <= p_as_of
       AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
     GROUP BY w.invoice_id) g
    HAVING sum(g.amount) > 0
$n$),
    -- 3. Notes.
    ('app.tg_cgi_check_allocation()',1,
     $o$        PERFORM app._cgi_recheck_note(p.company_id,p.id,'recorded',(later.payment).id,(later.allocation).id);
      END IF;
    END IF;
$o$,
     $n$        PERFORM app._cgi_recheck_note(p.company_id,p.id,'recorded',(later.payment).id,(later.allocation).id);
      END IF;
    ELSE PERFORM app._cgi_recheck_clear(later.payment,later.allocation,NULL,NULL);  -- 1619
    END IF;
$n$),
    ('app._cgi_check_later_cash(public.payments,bigint,uuid,uuid)',1,$o$    ELSIF event<>'recorded' THEN$o$,$n$    ELSE$n$),
    ('app._cgi_check_later_cash(public.payments,bigint,uuid,uuid)',1,$o$    ELSIF event<>'recorded' AND app._cgi_cash_eligible($o$,$n$    ELSIF app._cgi_cash_eligible($n$),
    ('app.tg_cgi_release_day()',1,
     $o$    IF OLD.fiscal_evidence IS NOT NULL THEN
$o$,
     $n$    -- 1619: a settlement undone has nothing left to calculate again.
    UPDATE public.record_notes SET deleted_at=now(),deleted_by=coalesce(app.current_user_id(),author_user_id)
      WHERE company_id=OLD.company_id AND cgi_recheck_allocation_id=OLD.id AND deleted_at IS NULL;
    IF OLD.fiscal_evidence IS NOT NULL THEN
$n$),
    -- 4. What the customer really withheld.
    ('app._cgi_replay(public.payments,uuid,bigint,uuid,jsonb,jsonb,jsonb,bigint,uuid,uuid)',1,
     $o$  RETURN app._cgi_settlement(p_lines,p_terms,history,p_gross);$o$,
     $n$  history:=app._cgi_settlement(p_lines,p_terms,history,p_gross);
  -- 1619: a withholding beyond what the document still allows is kept as the customer made it.
  IF p_terms ? 'ras_declared' AND history->>'status'='ACCEPTED' THEN
    history:=history||jsonb_build_object('ras',p_terms->'ras_declared','net',p_gross-(p_terms->>'ras_declared')::bigint);
  END IF;
  RETURN history;$n$),
    ('app.tg_cgi_allocation()',1,
     $o$  cited:=nullif(btrim(evidence->>'certificate_ref'),'');
$o$,
     $n$  -- 1619: more than all the invoice still allows after its credit notes is not a slip on this amount: the customer did it.
  -- Never more, with what is withheld already, than the rate on the VAT of the invoice before its credit notes (one centime of
  -- rounding per payment).
  IF p.direction='in' AND terms->>'credit_rule'='2' AND (result->>'ras_bp')::integer>0 AND gross-NEW.amount_centimes>(result->>'ras')::bigint
     AND (SELECT gross-NEW.amount_centimes+coalesce(sum((a.fiscal_evidence->>'ras')::bigint),0)
             <=round(tax*greatest((result->>'ras_bp')::integer,max((a.fiscal_evidence->>'ras_bp')::integer))/10000.0)+count(a.id)
            FROM public.payment_allocations a WHERE a.company_id=p.company_id AND a.invoice_id=doc AND a.released_at IS NULL
             AND a.id<>NEW.id AND (a.fiscal_evidence->>'ras')::bigint>0)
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
    p_amount := app._cgi_counted_cash(p_company, p_id, p_amount);  -- 1619
$n$),
    ('app._ledger_vat_cash_over(uuid,uuid,date,timestamptz,uuid,bigint,date)',1,
     $o$p.id, p.amount_centimes AS amt$o$,$n$p.id, app._cgi_counted_cash(p.company_id, p.id, p.amount_centimes) AS amt$n$),
    ('finance._run_alert_rules(uuid,date,timestamptz)',2,
     $o$p.id AS doc_id, p.amount_centimes AS amt,$o$,$n$p.id AS doc_id, app._cgi_counted_cash(p.company_id, p.id, p.amount_centimes) AS amt,$n$),
    -- A documented settlement undone that night: its cash counts again.
    ('finance._run_alert_rules(uuid,date,timestamptz)',2,
     $o$AND p.status = 'cleared' AND p.supplier_id IS NOT NULL
           AND p.created_at > p_enabled_at AND app._casablanca_day(p.created_at) = p_day
$o$,
     $n$AND p.status = 'cleared' AND p.supplier_id IS NOT NULL
           AND p.created_at > p_enabled_at AND (app._casablanca_day(p.created_at) = p_day OR EXISTS (  -- 1619
             SELECT 1 FROM public.payment_allocations a WHERE a.company_id = p.company_id AND a.payment_id = p.id
                AND a.fiscal_evidence ->> 'cash_counted' = 'false' AND app._casablanca_day(a.released_at) = p_day))
$n$)
  ) v(fn,times,old,new) LOOP
    SELECT pg_get_functiondef(r.fn::regprocedure) INTO body;
    n:=(length(body)-length(replace(body,r.old,'')))/length(r.old);
    IF n<>r.times THEN RAISE EXCEPTION '1619: % is not the version expected (% for %)',r.fn,n,left(r.old,60); END IF;
    EXECUTE replace(body,r.old,r.new);
  END LOOP;
END $patch$;

DO $own$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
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
    EXCEPTION WHEN OTHERS THEN RAISE NOTICE '1619: note of % kept (%)',r.id,SQLERRM;
    END;
  END LOOP;
END $notes$;
  $ddl$;
END $migration$;

-- Journal entries use Mosaid's posting rules, document locks and source-event replay.
-- Existing technical labels can be updated without changing a single posted account ID.
-- Account choices made after installing a published preview survive its repair.
DO $install$
BEGIN
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version='0329') THEN RETURN; END IF;
  ALTER TABLE public.ledger_extra_accounts DISABLE TRIGGER ledger_extra_accounts_immutable;
  UPDATE public.ledger_extra_accounts SET name=name||' [Verify]' WHERE code='34553' AND name='État – RAS de TVA subie (art. 117)';
  ALTER TABLE public.ledger_extra_accounts ENABLE TRIGGER ledger_extra_accounts_immutable;
  UPDATE public.ledger_accounts SET name=name||' [Verify]' WHERE code='34553' AND technical AND name='État – RAS de TVA subie (art. 117)';
  INSERT INTO public.ledger_extra_accounts(code,name) VALUES ('44581','État – RAS de TVA à reverser (art. 117) [Verify]');
  INSERT INTO public.ledger_accounts(company_id,code,name,parent_id,technical)
   SELECT p.company_id,x.code,x.name,p.id,true FROM public.ledger_extra_accounts x JOIN public.ledger_accounts p ON p.code='4458'
   WHERE x.code='44581' ON CONFLICT(company_id,code) DO NOTHING;
  INSERT INTO public.ledger_rule_defaults(key,code,allowed_prefixes) VALUES ('vat_withholding_payable','44581','{44}');
  ALTER TABLE public.ledger_account_rules DROP CONSTRAINT ledger_account_rules_key_check,
    ADD CONSTRAINT ledger_account_rules_key_check CHECK (key IN (
      'customers', 'customer_notes', 'customer_holdbacks', 'suppliers', 'supplier_notes', 'supplier_accruals',
      'customer_advances', 'supplier_advances',
      'vat_collected', 'vat_deductible', 'vat_deductible_assets', 'vat_due', 'vat_credit', 'vat_withheld', 'vat_on_advances', 'vat_withholding_payable',
      'vat_lost_charge', 'bank', 'cash', 'cheques_in_hand', 'cheques_deposited', 'notes_deposited', 'cheques_issued',
      'sales_goods', 'sales_finished', 'sales_no_item', 'sales_discount_goods', 'sales_discount_other',
      'purchase_discount_goods', 'purchase_discount_materials', 'purchase_goods', 'purchase_raw', 'purchase_consumable',
      'purchase_packaging', 'purchase_no_item', 'stock_goods', 'stock_raw', 'stock_consumable', 'stock_packaging',
      'stock_finished', 'var_goods', 'var_raw', 'var_consumable', 'var_packaging', 'var_finished', 'expense_default',
      'contract_penalties', 'holdback_other', 'cash_shortage', 'cash_surplus', 'opening_balance', 'result_profit', 'result_loss'));
  INSERT INTO public.ledger_account_rules(company_id,key,account_id,from_seed)
   SELECT a.company_id,'vat_withholding_payable',a.id,true FROM public.ledger_accounts a
   WHERE a.code='44581' AND a.active AND NOT a.is_group ON CONFLICT DO NOTHING;
END
$install$;

CREATE OR REPLACE FUNCTION app._cgi_ledger_lines(p_id uuid,p_event text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE
 a public.payment_allocations; p public.payments; day date; facts jsonb; lines jsonb:='[]'; row record;
 ar uuid; ap uuid; vat_acc uuid; charge uuid; labelled text:='Règlement fiscal CGI'; original uuid;
BEGIN
 SELECT * INTO STRICT a FROM public.payment_allocations WHERE id=p_id;
 SELECT * INTO STRICT p FROM public.payments WHERE company_id=a.company_id AND id=a.payment_id;
 IF a.direction<>'out' OR p_event NOT IN ('record','release') THEN RAISE EXCEPTION 'invalid_event'; END IF;
 facts:=a.fiscal_evidence; day:=CASE WHEN p_event='record' THEN (facts->>'applied_on')::date ELSE a.released_on END;
 IF day IS NULL THEN RAISE EXCEPTION 'invalid_date'; END IF;
 IF p_event='release' THEN
   SELECT id INTO original FROM public.ledger_entries WHERE company_id=a.company_id AND source_type='fiscal_allocation'
      AND source_id=p_id AND source_event='record';
 END IF;
 IF original IS NOT NULL THEN
   -- Configuration can change after settlement. Mirror the original journal accounts and tags.
   SELECT jsonb_agg(jsonb_build_object('account_id',l.account_id,'debit',l.credit_centimes,'credit',l.debit_centimes,
     'supplier_id',l.supplier_id,'vat_rate_bp',l.vat_rate_bp,'label',l.label) ORDER BY l.line_no)
     INTO lines FROM public.ledger_lines l WHERE l.company_id=a.company_id AND l.entry_id=original;
 ELSE
   IF (facts->>'ras')::bigint>0 THEN
     ap:=(app._ledger_rule(a.company_id,'suppliers')).account_id;
     ar:=(app._ledger_rule(a.company_id,'vat_withholding_payable')).account_id;
     lines:=lines||jsonb_build_array(jsonb_build_object('account_id',ap,'debit',(facts->>'ras')::bigint,
            'supplier_id',p.supplier_id,'label','RAS TVA fournisseur'),
            jsonb_build_object('account_id',ar,'credit',(facts->>'ras')::bigint,'label','RAS TVA à reverser'));
   END IF;
   charge:=(app._ledger_rule(a.company_id,'vat_lost_charge')).account_id;
   FOR row IN SELECT x.rate_bp,x.assets,sum(x.lost)::bigint AS amount FROM jsonb_to_recordset(facts->'lines') x(rate_bp int,assets boolean,lost bigint)
       WHERE x.lost>0 GROUP BY x.rate_bp,x.assets LOOP
     -- The native bill entry identifies the actual deductible account. A TTC-cost bill
     -- already expensed its VAT on confirmation and has no such debit to transfer.
     SELECT l.account_id INTO vat_acc FROM public.ledger_entries e JOIN public.ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id)
       JOIN public.ledger_accounts ac ON (ac.company_id,ac.id)=(l.company_id,l.account_id)
       WHERE e.company_id=a.company_id AND e.source_id=a.supplier_invoice_id AND e.source_type='supplier_invoice' AND e.source_event='confirm'
        AND l.vat_rate_bp IS NOT DISTINCT FROM row.rate_bp AND l.debit_centimes>0 AND ac.code LIKE '34%'
        AND (ac.code LIKE '34551%' OR l.account_id=(app._ledger_rule(a.company_id,'vat_deductible_assets',NULL,NULL,row.rate_bp)).account_id)=row.assets
       ORDER BY l.line_no LIMIT 1;
     IF vat_acc IS NOT NULL THEN
       lines:=lines||jsonb_build_array(jsonb_build_object('account_id',charge,'debit',row.amount,'label','TVA non déductible art. 106-II'),
        jsonb_build_object('account_id',vat_acc,'credit',row.amount,'vat_rate_bp',row.rate_bp,'label','TVA non déductible art. 106-II'));
     END IF;
   END LOOP;
   IF p_event='release' THEN
     SELECT coalesce(jsonb_agg((x-'debit'-'credit')||jsonb_build_object('debit',coalesce(x->'credit','0'),'credit',coalesce(x->'debit','0'))),'[]')
       INTO lines FROM jsonb_array_elements(lines) x;
   END IF;
 END IF;
 RETURN jsonb_build_object('journal','OD','date',day,'doc_date',day,'origin','auto','late','refuse','label',labelled,'lines',lines);
END $$;

CREATE OR REPLACE FUNCTION app._cgi_post_allocation(p_id uuid,p_event text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE shaped jsonb:=app._cgi_ledger_lines(p_id,p_event); company uuid;
BEGIN
 SELECT company_id INTO STRICT company FROM public.payment_allocations WHERE id=p_id;
 PERFORM app._ledger_post(company,'OD',(shaped->>'date')::date,(shaped->>'doc_date')::date,'auto','fiscal_allocation',
 p_id,p_event,shaped->>'label',shaped->'lines','refuse');
END $$;

-- An existing customer certificate can be attached to its net payment exactly once.
-- Linking it keeps its original journal, certificate ID and posting account.
DROP TRIGGER ledger_vat_withholdings_immutable ON public.ledger_vat_withholdings;
CREATE TRIGGER ledger_vat_withholdings_immutable BEFORE UPDATE OR DELETE ON public.ledger_vat_withholdings
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('cancelled_at','cancelled_on','cancelled_by','cancel_reason','settlement_allocation_id');
CREATE OR REPLACE FUNCTION app.record_vat_withholding_once(p_event uuid, p_invoice_id uuid, p_amount_centimes bigint, p_withheld_on date,
                                                p_certificate_ref text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    inv       public.invoices;
    v_live    boolean;
    v_prev    bigint;
    v_open    bigint;
    v_linked  bigint;
    v_id      uuid;
  BEGIN
    PERFORM app.require_permission('payments.record');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_invoice_id, p_amount_centimes, p_withheld_on, p_certificate_ref)::text);
    v := app._event_begin(p_event, 'vat_withholding', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF inv.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF inv.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE;
    IF NOT coalesce(v_live, false) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_certificate_ref IS NULL OR btrim(p_certificate_ref) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_withheld_on IS NULL OR p_withheld_on > app.today() OR p_withheld_on < inv.invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF EXISTS (SELECT 1 FROM public.ledger_vat_withholdings w
        WHERE w.company_id=v_company AND w.invoice_id=inv.id AND w.cancelled_at IS NULL AND w.settlement_allocation_id IS NOT NULL
          AND w.withheld_on=p_withheld_on AND w.amount_centimes=p_amount_centimes AND w.certificate_ref=btrim(p_certificate_ref)) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    SELECT coalesce(sum(w.amount_centimes), 0),
           coalesce(sum(w.amount_centimes) FILTER (WHERE w.settlement_allocation_id IS NOT NULL),0) INTO v_prev,v_linked
      FROM public.ledger_vat_withholdings w
     WHERE w.company_id = v_company AND w.invoice_id = inv.id AND w.cancelled_at IS NULL;
    -- The open balance already includes RAS discharged by a linked net payment.
    v_open := app._document_open('in', inv.id) + v_linked;
    IF v_prev + p_amount_centimes > inv.vat_centimes OR v_prev + p_amount_centimes > v_open THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    INSERT INTO public.ledger_vat_withholdings (company_id, invoice_id, amount_centimes, withheld_on, certificate_ref, created_by)
    VALUES (v_company, inv.id, p_amount_centimes, p_withheld_on, btrim(p_certificate_ref), app.current_user_id())
    RETURNING id INTO v_id;
    RETURN app._event_end(p_event, 'vat_withholding', h, v_id);
  END
  $$;

CREATE OR REPLACE FUNCTION app.tg_cgi_certificate_link() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
BEGIN
  IF OLD.settlement_allocation_id IS NOT NULL OR NEW.settlement_allocation_id IS NULL OR OLD.cancelled_at IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM public.payment_allocations a JOIN public.payments p ON (p.company_id,p.id)=(a.company_id,a.payment_id)
      WHERE (a.company_id,a.id)=(NEW.company_id,NEW.settlement_allocation_id) AND a.invoice_id=NEW.invoice_id
        AND a.released_at IS NULL AND (a.fiscal_evidence->>'applied_on')::date=NEW.withheld_on AND a.fiscal_evidence->>'certificate_ref'=NEW.certificate_ref
        AND (a.fiscal_evidence->>'ras')::bigint=NEW.amount_centimes) THEN RAISE EXCEPTION 'immutable_row'; END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_cgi_certificate_link() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_certificate_link() FROM PUBLIC;
DROP TRIGGER IF EXISTS cgi_certificate_link ON public.ledger_vat_withholdings;
CREATE TRIGGER cgi_certificate_link BEFORE UPDATE OF settlement_allocation_id ON public.ledger_vat_withholdings
  FOR EACH ROW EXECUTE FUNCTION app.tg_cgi_certificate_link();

CREATE OR REPLACE FUNCTION app.tg_cgi_post_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE p public.payments; f jsonb:=NEW.fiscal_evidence; event text:=CASE WHEN TG_OP='INSERT' THEN 'record' ELSE 'release' END; live boolean;
  vat_total bigint; certified bigint; prior_certificate uuid;
BEGIN
 IF f IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO STRICT p FROM public.payments WHERE company_id=NEW.company_id AND id=NEW.payment_id;
 -- 0328 holds all document and month locks through this journal write.
 SELECT s.live INTO live FROM public.ledger_settings s WHERE s.company_id=NEW.company_id FOR SHARE;
 IF NEW.direction='in' AND (f->>'ras')::bigint>0 THEN
   IF TG_OP='INSERT' THEN
     SELECT w.id INTO prior_certificate FROM public.ledger_vat_withholdings w
       WHERE w.company_id=NEW.company_id AND w.invoice_id=NEW.invoice_id AND w.cancelled_at IS NULL
         AND w.certificate_ref=f->>'certificate_ref' AND w.withheld_on=(f->>'applied_on')::date AND w.amount_centimes=(f->>'ras')::bigint
       ORDER BY w.id LIMIT 1 FOR UPDATE;
     IF FOUND THEN
       UPDATE public.ledger_vat_withholdings SET settlement_allocation_id=NEW.id WHERE company_id=NEW.company_id AND id=prior_certificate
        AND settlement_allocation_id IS NULL;
       IF NOT FOUND THEN RAISE EXCEPTION 'document_linked'; END IF;
     ELSE
       SELECT vat_centimes INTO vat_total FROM public.invoices WHERE company_id=NEW.company_id AND id=NEW.invoice_id;
       SELECT coalesce(sum(w.amount_centimes),0) INTO certified FROM public.ledger_vat_withholdings w
        WHERE w.company_id=NEW.company_id AND w.invoice_id=NEW.invoice_id AND w.cancelled_at IS NULL;
       IF certified+(f->>'ras')::bigint>vat_total THEN RAISE EXCEPTION 'over_allocated'; END IF;
       INSERT INTO public.ledger_vat_withholdings(company_id,invoice_id,amount_centimes,withheld_on,certificate_ref,created_by,settlement_allocation_id)
         VALUES (NEW.company_id,NEW.invoice_id,(f->>'ras')::bigint,(f->>'applied_on')::date,f->>'certificate_ref',NEW.created_by,NEW.id);
     END IF;
   ELSE
     IF EXISTS(SELECT 1 FROM public.vat_returns v WHERE v.company_id=NEW.company_id AND v.period_end>=NEW.released_on) THEN
       RAISE EXCEPTION 'period_locked'; END IF;
     UPDATE public.ledger_vat_withholdings SET cancelled_at=NEW.released_at,cancelled_on=NEW.released_on,
       cancelled_by=NEW.released_by,cancel_reason='Annulation du règlement' WHERE company_id=NEW.company_id AND settlement_allocation_id=NEW.id AND cancelled_at IS NULL;
   END IF;
 ELSIF NEW.direction='out' AND coalesce(live,false) AND ((f->>'ras')::bigint>0 OR (f->>'lost')::bigint>0) THEN
   PERFORM app._cgi_post_allocation(NEW.id,event);
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cgi_post_settlement ON public.payment_allocations;
CREATE TRIGGER cgi_post_settlement AFTER INSERT OR UPDATE OF released_at ON public.payment_allocations
 FOR EACH ROW EXECUTE FUNCTION app.tg_cgi_post_allocation();

CREATE OR REPLACE FUNCTION app.tg_linked_certificate_cancel() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
BEGIN
 IF OLD.settlement_allocation_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.payment_allocations a
   WHERE (a.company_id,a.id)=(OLD.company_id,OLD.settlement_allocation_id) AND a.released_at IS NULL) THEN RAISE EXCEPTION 'document_linked'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cgi_linked_certificate ON public.ledger_vat_withholdings;
CREATE TRIGGER cgi_linked_certificate BEFORE UPDATE OF cancelled_at ON public.ledger_vat_withholdings
 FOR EACH ROW EXECUTE FUNCTION app.tg_linked_certificate_cancel();
-- Keep the source expense VAT lines for the relevé. Post the assessed loss once as a separate
-- adjustment, then mirror its actual accounts when the expense is cancelled.
DO $install$
BEGIN
  IF to_regprocedure('app._ledger_from_expense_native(uuid,text)') IS NULL THEN
    ALTER FUNCTION app._ledger_from_expense(uuid,text) RENAME TO _ledger_from_expense_native;
  END IF;
END
$install$;
CREATE OR REPLACE FUNCTION app._ledger_from_expense(p_id uuid,p_event text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE
  e public.expenses;
  native uuid;
  loss bigint;
  day date;
  original uuid;
  lines jsonb;
  v_label text := 'TVA non déductible art. 106-II';
BEGIN
  native := app._ledger_from_expense_native(p_id,p_event);
  SELECT * INTO STRICT e FROM public.expenses WHERE id=p_id;
  loss := (e.cash_fiscal_evidence->>'lost')::bigint;
  IF native IS NULL OR coalesce(loss,0)=0 THEN RETURN native; END IF;
  IF p_event='confirm' THEN
    day := e.expense_date;
    SELECT jsonb_agg(jsonb_build_object('account_id',l.account_id,'credit',loss,
                  'vat_rate_bp',l.vat_rate_bp,'supplier_id',l.supplier_id,'label',v_label)) INTO lines
      FROM public.ledger_lines l WHERE l.company_id=e.company_id AND l.entry_id=native
       AND l.vat_base_centimes IS NOT NULL AND l.debit_centimes=e.vat_centimes;
    -- A permanently non-deductible or TTC-basis expense has no VAT debit to reclassify.
    IF lines IS NULL THEN RETURN native; END IF;
    lines := lines||jsonb_build_array(jsonb_build_object('account_id',
                (app._ledger_rule(e.company_id,'vat_lost_charge')).account_id,'debit',loss,'label',v_label));
  ELSE
    day := app._casablanca_day(e.cancelled_at);
    SELECT id INTO original FROM public.ledger_entries WHERE company_id=e.company_id
      AND source_type='fiscal_expense' AND source_id=p_id AND source_event='confirm';
    IF original IS NULL THEN RETURN native; END IF;
    SELECT jsonb_agg(jsonb_build_object('account_id',l.account_id,'debit',l.credit_centimes,
                 'credit',l.debit_centimes,'vat_rate_bp',l.vat_rate_bp,'supplier_id',l.supplier_id,'label',v_label)
                 ORDER BY l.line_no) INTO lines
      FROM public.ledger_lines l WHERE l.company_id=e.company_id AND l.entry_id=original;
  END IF;
  PERFORM app._ledger_post(e.company_id,'OD',day,day,'auto','fiscal_expense',p_id,p_event,v_label,lines,'slide');
  RETURN native;
END $$;
ALTER FUNCTION app._ledger_from_expense(uuid,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_from_expense(uuid,text) FROM PUBLIC,app_user;

CREATE OR REPLACE FUNCTION app._ledger_pending_events(p_company uuid)
  RETURNS TABLE (source_type text, source_id uuid, source_event text, event_date date, rnk integer, ord1 timestamptz, ord2 bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x.source_type, x.source_id, x.source_event, x.event_date, x.rnk, x.ord1, x.ord2
      FROM (
        SELECT 'invoice'::text AS source_type, i.id AS source_id, 'post'::text AS source_event, i.invoice_date AS event_date,
               0 AS rnk, i.posted_at AS ord1, 0::bigint AS ord2
          FROM public.invoices i WHERE i.company_id = p_company AND i.status = 'posted'
        UNION ALL
        SELECT 'invoice_holdback', h.id, 'release', h.released_on, 0, h.created_at, 0
          FROM public.invoice_holdbacks h
         WHERE h.company_id = p_company AND h.kind = 'retenue_garantie' AND h.released_on IS NOT NULL
        UNION ALL
        SELECT 'supplier_invoice', s.id, 'confirm', s.invoice_date, 0, s.decided_at, 0
          FROM public.supplier_invoices s WHERE s.company_id = p_company AND s.status::text = 'confirmed'
        UNION ALL
        SELECT 'expense', e.id, 'confirm', e.expense_date, 0, e.decided_at, 0
          FROM public.expenses e WHERE e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
        UNION ALL
        SELECT 'expense', e.id, 'cancel', app._casablanca_day(e.cancelled_at), 1, e.cancelled_at, 0
          FROM public.expenses e WHERE e.company_id = p_company AND e.status::text = 'cancelled'
        UNION ALL
        SELECT 'payment', h.payment_id, 'status:' || h.seq::text, h.on_day, 0, h.changed_at, h.seq
          FROM public.payment_status_history h WHERE h.company_id = p_company
        UNION ALL
        SELECT 'cash_movement', m.id, 'move', m.occurred_on, 0, m.created_at, m.seq
          FROM public.cash_movements m WHERE m.company_id = p_company
        UNION ALL
        SELECT 'stock_movement', m.id, 'move', app._casablanca_day(m.occurred_at),
               CASE WHEN m.movement_type::text = 'reversal' THEN 1 ELSE 0 END, m.created_at, 0
          FROM public.stock_movements m WHERE m.company_id = p_company
        UNION ALL
        SELECT 'vat_withholding', w.id, 'record', w.withheld_on, 0, w.created_at, 0
          FROM public.ledger_vat_withholdings w WHERE w.company_id = p_company
        UNION ALL
        SELECT 'vat_withholding', w.id, 'cancel', w.cancelled_on, 1, w.cancelled_at, 0
          FROM public.ledger_vat_withholdings w WHERE w.company_id = p_company AND w.cancelled_at IS NOT NULL
        UNION ALL
        SELECT 'fiscal_allocation', a.id, z.event, z.day, z.rank, z.ts, 0
          FROM public.payment_allocations a JOIN public.payments p ON (p.company_id,p.id)=(a.company_id,a.payment_id)
          CROSS JOIN LATERAL (VALUES ('record',(a.fiscal_evidence->>'applied_on')::date,0,a.created_at),('release',a.released_on,1,a.released_at)) z(event,day,rank,ts)
         WHERE a.company_id=p_company AND a.direction='out' AND z.day IS NOT NULL
           AND ((a.fiscal_evidence->>'ras')::bigint>0 OR (a.fiscal_evidence->>'lost')::bigint>0)
      ) x
     WHERE NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                        WHERE ev.company_id = p_company AND ev.source_type = x.source_type AND ev.source_id = x.source_id
                          AND ev.source_event = x.source_event)
  $$;
CREATE OR REPLACE FUNCTION app._ledger_event_lines(p_type text, p_id uuid, p_event text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_opening_credit jsonb;
  BEGIN
    IF p_type='fiscal_allocation' THEN
      RETURN app._cgi_ledger_lines(p_id,p_event);
    ELSIF p_type = 'invoice' THEN
      RETURN app._ledger_lines_invoice(p_id);
    ELSIF p_type = 'invoice_holdback' THEN
      RETURN app._ledger_lines_holdback_release(p_id);
    ELSIF p_type = 'supplier_invoice' THEN
      SELECT jsonb_build_object('lines', jsonb_build_array(jsonb_build_object(
               'account_id', (app._ledger_rule(s.company_id, 'suppliers')).account_id,
               'debit', s.total_centimes, 'supplier_id', s.supplier_id)))
        INTO v_opening_credit
        FROM public.supplier_invoices s
        JOIN public.ledger_document_options o ON (o.company_id, o.target_id) = (s.company_id, s.id)
       WHERE s.id = p_id AND s.kind = 'credit_note' AND o.target_type = 'supplier_invoice' AND o.credit_note_reason = 'discount';
      IF FOUND THEN RETURN v_opening_credit; END IF;
      RETURN app._ledger_lines_supplier_invoice(p_id);
    ELSIF p_type = 'payment' THEN
      RETURN app._ledger_lines_payment_status(substr(p_event, 8)::bigint);
    ELSIF p_type = 'vat_withholding' THEN
      RETURN app._ledger_lines_vat_withholding(p_id, p_event);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE OR REPLACE FUNCTION app._ledger_event_post(p_type text, p_id uuid, p_event text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_type='fiscal_allocation' THEN
      PERFORM app._cgi_post_allocation(p_id,p_event);
    ELSIF p_type = 'invoice' THEN
      PERFORM app._ledger_from_invoice(p_id);
    ELSIF p_type = 'invoice_holdback' THEN
      PERFORM app._ledger_from_holdback_release(p_id);
    ELSIF p_type = 'supplier_invoice' THEN
      PERFORM app._ledger_from_supplier_invoice(p_id);
    ELSIF p_type = 'expense' THEN
      PERFORM app._ledger_from_expense(p_id, p_event);
    ELSIF p_type = 'payment' THEN
      PERFORM app._ledger_from_payment_status(substr(p_event, 8)::bigint);
    ELSIF p_type = 'cash_movement' THEN
      PERFORM app._ledger_from_cash_movement(p_id);
    ELSIF p_type = 'stock_movement' THEN
      PERFORM app._ledger_from_stock_movement(p_id);
    ELSIF p_type = 'vat_withholding' THEN
      PERFORM app._ledger_from_vat_withholding(p_id, p_event);
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;
CREATE OR REPLACE FUNCTION app._ledger_carry_in(p_company uuid, p_start date) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_n     integer := 0;
    v_lines jsonb;
    v_id    uuid;
    b       record;
    v_acc   uuid;
    v_amt   bigint;
  BEGIN
    -- Customers and suppliers: the pure builders over the events before the start, partner-account lines only, netted.
    FOR b IN SELECT * FROM (VALUES ('customer', 'carry_in:customers', 'Report des soldes clients'),
                                   ('supplier', 'carry_in:suppliers', 'Report des soldes fournisseurs')) AS q (kind, event, label) LOOP
      WITH ev AS MATERIALIZED (
        SELECT p.source_type, p.source_id, p.source_event
          FROM app._ledger_pending_events(p_company) p
         WHERE p.event_date < p_start AND p.source_type IN ('invoice', 'invoice_holdback', 'supplier_invoice', 'payment', 'vat_withholding', 'fiscal_allocation')
      ), net AS (
        SELECT x.account_id, x.customer_id, x.supplier_id,
               sum(coalesce(x.debit, 0)) - sum(coalesce(x.credit, 0)) AS net
          FROM ev
          CROSS JOIN LATERAL app._ledger_event_lines(ev.source_type, ev.source_id, ev.source_event) j
          CROSS JOIN LATERAL jsonb_to_recordset(coalesce(j -> 'lines', '[]'::jsonb))
                 AS x (account_id uuid, debit bigint, credit bigint, customer_id uuid, supplier_id uuid)
          JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = x.account_id AND a.partner_kind = b.kind
         GROUP BY x.account_id, x.customer_id, x.supplier_id
        HAVING sum(coalesce(x.debit, 0)) - sum(coalesce(x.credit, 0)) <> 0
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', n.account_id, 'debit', greatest(n.net, 0), 'credit', greatest(-n.net, 0),
                                                   'customer_id', n.customer_id, 'supplier_id', n.supplier_id, 'label', b.label)), '[]'::jsonb)
        INTO v_lines FROM net n;
      v_id := app._ledger_carry_post(p_company, p_start, b.event, b.label, v_lines);
      IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;
    END LOOP;

    -- Stock: the stored value of every movement before the start, per frozen nature, per stock account (the stock check at start - 1).
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', s.account_id, 'debit', greatest(s.net, 0), 'credit', greatest(-s.net, 0),
                                                 'label', 'Report du stock')), '[]'::jsonb)
      INTO v_lines
      FROM (
        SELECT k.account_id, sum(k.net)::bigint AS net
          FROM (SELECT (app._ledger_rule(p_company, app._ledger_nature_key('stock_', v.nature))).account_id AS account_id, v.net
                  FROM (SELECT n.nature, sum(m.value_centimes)::bigint AS net
                          FROM public.stock_movements m
                          JOIN public.ledger_item_natures n ON n.company_id = m.company_id AND n.item_id = m.item_id
                         WHERE m.company_id = p_company AND app._casablanca_day(m.occurred_at) < p_start
                         GROUP BY n.nature) v) k
         GROUP BY k.account_id
        HAVING sum(k.net) <> 0
      ) s;
    v_id := app._ledger_carry_post(p_company, p_start, 'carry_in:stock', 'Report du stock', v_lines);
    IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;

    -- Cash: per box, the sum of its movements before the start.
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', (app._ledger_rule(p_company, 'cash', 'cash_register', c.register_id)).account_id,
                                                 'debit', greatest(c.net, 0), 'credit', greatest(-c.net, 0),
                                                 'cash_register_id', c.register_id, 'label', 'Report de caisse')), '[]'::jsonb)
      INTO v_lines
      FROM (SELECT m.register_id, sum(m.amount_centimes)::bigint AS net
              FROM public.cash_movements m
             WHERE m.company_id = p_company AND m.occurred_on < p_start
             GROUP BY m.register_id
            HAVING sum(m.amount_centimes) <> 0) c;
    v_id := app._ledger_carry_post(p_company, p_start, 'carry_in:cash', 'Report de caisse', v_lines);
    IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;

    -- Cheques and LCN on their own (non partner) accounts: payments whose last status on start - 1 sits there.
    v_lines := '[]'::jsonb;
    FOR b IN
      SELECT * FROM (VALUES
        ('cheques_in_hand',   'in',  'cheque', ARRAY['recorded']::text[],               1),
        ('cheques_deposited', 'in',  'cheque', ARRAY['deposited']::text[],              1),
        ('notes_deposited',   'in',  'lcn',    ARRAY['deposited']::text[],              1),
        ('cheques_issued',    'out', 'cheque', ARRAY['recorded', 'deposited']::text[], -1)
      ) AS q (key, direction, method, statuses, sign)
    LOOP
      v_acc := (app._ledger_rule(p_company, b.key)).account_id;
      IF EXISTS (SELECT 1 FROM public.ledger_accounts a WHERE a.company_id = p_company AND a.id = v_acc AND a.partner_kind IS NOT NULL) THEN
        CONTINUE;   -- a partner account: its balance came with the partner lines
      END IF;
      IF b.key = 'cheques_issued' AND EXISTS (SELECT 1 FROM public.ledger_account_rules r WHERE r.company_id = p_company AND r.key = 'bank' AND r.account_id = v_acc) THEN
        CONTINUE;   -- pointed to the bank: nothing sits on its own account
      END IF;
      SELECT coalesce(sum(p.amount_centimes), 0)::bigint INTO v_amt
        FROM (SELECT DISTINCT ON (hh.payment_id) hh.payment_id, hh.status
                FROM public.payment_status_history hh
               WHERE hh.company_id = p_company AND hh.on_day < p_start
               ORDER BY hh.payment_id, hh.seq DESC) lst
        JOIN public.payments p ON p.company_id = p_company AND p.id = lst.payment_id
       WHERE p.direction = b.direction AND p.method::text = b.method AND lst.status::text = ANY (b.statuses);
      IF v_amt <> 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc,
          CASE WHEN b.sign > 0 THEN 'debit' ELSE 'credit' END, v_amt, 'label', 'Report des chèques et effets'));
      END IF;
    END LOOP;
    v_id := app._ledger_carry_post(p_company, p_start, 'carry_in:instruments', 'Report des chèques et effets', v_lines);
    IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;

    -- Everything before the start is now handled: a row per event, so events_posted does not count it.
    INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
    SELECT p_company, p.source_type, p.source_id, p.source_event, NULL, 'before_start'
      FROM app._ledger_pending_events(p_company) p
     WHERE p.event_date < p_start
    ON CONFLICT (company_id, source_type, source_id, source_event) DO NOTHING;
    RETURN v_n;
  END
  $$;
CREATE OR REPLACE FUNCTION app._cgi_supplier_ras(p_company uuid,p_as_of date)
RETURNS TABLE(supplier uuid,amount bigint) LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
 SELECT p.supplier_id,sum((a.fiscal_evidence->>'ras')::bigint)::bigint
 FROM public.payment_allocations a JOIN public.payments p ON (p.company_id,p.id)=(a.company_id,a.payment_id)
 WHERE a.company_id=p_company AND a.direction='out' AND (a.fiscal_evidence->>'ras')::bigint>0
 AND (p_as_of IS NULL OR (a.fiscal_evidence->>'applied_on')::date<=p_as_of) AND (a.released_at IS NULL OR a.released_on>p_as_of) GROUP BY p.supplier_id
$$;
CREATE OR REPLACE FUNCTION app._ledger_checks_purchases(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_start   date;
    v_ht      boolean;
    v_exp     bigint;
    v_act     bigint;
    v_manual  bigint;
    v_accrual bigint;
    v_n       bigint;
    v_missing bigint := 0;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    -- List each affected settlement for the accountant, including evidence-only companies.
    RETURN QUERY SELECT DISTINCT ON (a.id) 'cgi_recheck_'||a.id,format('Règlement %s/%s · %s',q.year,q.number,n.body),
        0::bigint,0::bigint,0::bigint,false
      FROM public.record_notes n JOIN public.payment_allocations a ON (a.company_id,a.id)=(n.company_id,n.cgi_recheck_allocation_id)
      JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
      JOIN public.payments cheque ON (cheque.company_id,cheque.id)=(n.company_id,n.cgi_bounced_payment_id)
      WHERE n.company_id=v_company AND n.cgi_recheck_allocation_id IS NOT NULL
        AND (p_as_of IS NULL OR greatest(cheque.status_changed_on,q.paid_on)<=p_as_of)
        AND (a.released_at IS NULL OR a.released_on>p_as_of)
      ORDER BY a.id,cheque.status_changed_on DESC,n.id;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');
    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = v_company;

    -- Payables.
    SELECT coalesce(sum(l.credit_centimes - l.debit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));
    SELECT coalesce(sum(l.credit_centimes - l.debit_centimes) FILTER (WHERE e.origin = 'manual'), 0),
           coalesce(sum(l.credit_centimes - l.debit_centimes) FILTER (WHERE e.origin = 'accrual'), 0)
      INTO v_manual, v_accrual
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin IN ('manual', 'accrual')
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT
      coalesce((SELECT sum(CASE WHEN s.kind = 'credit_note' THEN -s.total_centimes ELSE s.total_centimes END)
                  FROM public.supplier_invoices s
                 WHERE s.company_id = v_company AND s.status = 'confirmed' AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)), 0)
      -- Supplier payments by their status on p_as_of (last history row with on_day <= p_as_of, highest seq; no row = not
      -- counted). Counted when cleared, or a cheque recorded / deposited (the money left 441x for 51419 / the bank). Not
      -- counted: bounced, cancelled, and an LCN recorded / deposited (it sits on supplier_notes 4415, a SUPPLIER partner
      -- account (prefix 441), so it is still in "actual"; keep this in step with the account class of that key).
      - coalesce((SELECT sum(p.amount_centimes)
                    FROM public.payments p
                    JOIN LATERAL (SELECT h.status FROM public.payment_status_history h
                                   WHERE h.company_id = p.company_id AND h.payment_id = p.id AND (p_as_of IS NULL OR h.on_day <= p_as_of)
                                   ORDER BY h.seq DESC LIMIT 1) st ON true
                   WHERE p.company_id = v_company AND p.direction = 'out'
                     AND (st.status::text = 'cleared' OR (p.method::text = 'cheque' AND st.status::text IN ('recorded', 'deposited')))), 0)
      - coalesce((SELECT sum(amount) FROM app._cgi_supplier_ras(v_company,p_as_of)),0)
      + v_manual + v_accrual
      INTO v_exp;
    RETURN QUERY SELECT 'payables'::text, 'Fournisseurs : écritures = factures, avoirs, règlements'::text, v_exp, v_act, v_act - v_exp, true;

    -- Deductible VAT of bills and expenses.
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'auto'
                                  AND e.source_type IN ('supplier_invoice', 'expense', 'fiscal_expense')
     WHERE l.company_id = v_company
       AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r
                             WHERE r.company_id = v_company AND r.key IN ('vat_deductible', 'vat_deductible_assets'))
       AND e.doc_date >= v_start AND (p_as_of IS NULL OR e.doc_date <= p_as_of);
    -- Expected = what is booked + the deductible VAT of documents whose event was never handled (no source-event row):
    -- a rule, a supplier's IF or a setting changed after posting never makes this row differ, a missing entry does.
    v_exp := v_act;
    IF v_ht THEN
      SELECT coalesce(sum(CASE WHEN s.kind = 'credit_note' THEN -x.vat_centimes ELSE x.vat_centimes END), 0) INTO v_missing
        FROM public.supplier_invoices s
        JOIN public.supplier_invoice_lines x ON x.company_id = s.company_id AND x.supplier_invoice_id = s.id
        CROSS JOIN LATERAL app._ledger_bill_line_rule(x.id) g
       WHERE s.company_id = v_company AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
         AND s.invoice_date >= v_start AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)
         AND g.deductible
         AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                          WHERE ev.company_id = s.company_id AND ev.source_type = 'supplier_invoice' AND ev.source_id = s.id AND ev.source_event = 'confirm');
      v_missing := v_missing
        + coalesce((SELECT sum(x.vat_centimes)
                      FROM public.expenses x CROSS JOIN LATERAL app._ledger_expense_rule(x.id) g
                     WHERE x.company_id = v_company AND x.status::text IN ('confirmed', 'cancelled') AND g.deductible
                       AND x.expense_date >= v_start AND (p_as_of IS NULL OR x.expense_date <= p_as_of)
                       AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = x.company_id AND ev.source_type = 'expense' AND ev.source_id = x.id AND ev.source_event = 'confirm')), 0)
        - coalesce((SELECT sum(x.vat_centimes)
                      FROM public.expenses x CROSS JOIN LATERAL app._ledger_expense_rule(x.id) g
                     WHERE x.company_id = v_company AND x.status::text = 'cancelled' AND g.deductible
                       AND x.expense_date >= v_start
                       AND app._casablanca_day(x.cancelled_at) >= v_start
                       AND (p_as_of IS NULL OR app._casablanca_day(x.cancelled_at) <= p_as_of)
                       AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = x.company_id AND ev.source_type = 'expense' AND ev.source_id = x.id AND ev.source_event = 'cancel')), 0);
      v_exp := v_exp + v_missing;
    END IF;
    RETURN QUERY SELECT 'purchase_vat'::text, 'TVA récupérable : écritures = factures et dépenses'::text, v_exp, v_act, v_act - v_exp, true;

    -- Blocking, needs no rule: the VAT of every bill / expense entry is bounded by the document itself (V = sum of debit - credit
    -- of the lines that carry a VAT base). Catches VAT booked for more than the document, a wrong sign, VAT on a bill that
    -- should carry none. Under-booking (deductible VAT left in the charge) stays invisible by design.
    --   bill invoice: 0 <= V <= vat;  credit note: -vat <= V <= 0;  opening: V = 0;
    --   expense confirm: V in (0, vat);  expense cancel: V = -(V of the confirm entry).
    SELECT count(*) INTO v_n
      FROM (SELECT en.id, en.source_type, en.source_id, en.source_event,
                   coalesce((SELECT sum(l.debit_centimes - l.credit_centimes) FROM public.ledger_lines l
                              WHERE l.company_id = en.company_id AND l.entry_id = en.id AND l.vat_base_centimes IS NOT NULL), 0) AS v
              FROM public.ledger_entries en
             WHERE en.company_id = v_company AND en.source_type IN ('supplier_invoice', 'expense') AND en.source_event IN ('confirm', 'cancel')
               AND (p_as_of IS NULL OR en.entry_date <= p_as_of)) q
      LEFT JOIN public.supplier_invoices s ON q.source_type = 'supplier_invoice' AND s.company_id = v_company AND s.id = q.source_id
      LEFT JOIN public.expenses x ON q.source_type = 'expense' AND x.company_id = v_company AND x.id = q.source_id
      LEFT JOIN LATERAL (SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) AS v, count(DISTINCT c.id) AS n
                           FROM public.ledger_entries c
                           JOIN public.ledger_lines l ON l.company_id = c.company_id AND l.entry_id = c.id AND l.vat_base_centimes IS NOT NULL
                          WHERE c.company_id = v_company AND c.source_type = 'expense' AND c.source_id = q.source_id AND c.source_event = 'confirm'
                            AND q.source_type = 'expense' AND q.source_event = 'cancel') cv ON true
     WHERE CASE
             WHEN q.source_type = 'supplier_invoice' THEN
               CASE s.kind::text
                 WHEN 'invoice'     THEN NOT (q.v >= 0 AND q.v <= s.vat_centimes)
                 WHEN 'credit_note' THEN NOT (q.v <= 0 AND q.v >= -s.vat_centimes)
                 WHEN 'opening'     THEN q.v <> 0
                 ELSE false
               END
             WHEN q.source_event = 'confirm' THEN q.v NOT IN (0, x.vat_centimes)
             -- Task 8: the confirm was carried in at activation (source row before_start, no entry): the cancel reverses the
             -- deductible VAT of the document, so 0 >= V >= -vat, like a bill credit note.
             WHEN cv.n = 0 AND EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = v_company AND ev.source_type = 'expense' AND ev.source_id = q.source_id
                                          AND ev.source_event = 'confirm' AND ev.reason = 'before_start')
               THEN NOT (q.v <= 0 AND q.v >= -x.vat_centimes)
             ELSE q.v <> -cv.v
           END;
    RETURN QUERY SELECT 'purchase_vat_docs'::text, 'TVA récupérable : écritures bornées par les documents'::text, 0::bigint, v_n, v_n, true;

    -- Compare each booked expense adjustment to the frozen assessment on the native VAT account.
    SELECT count(*) INTO v_n
      FROM public.expenses x
      JOIN public.ledger_entries e ON e.company_id=x.company_id AND e.source_type='expense'
           AND e.source_id=x.id AND e.source_event='confirm'
      JOIN public.ledger_lines n ON (n.company_id,n.entry_id)=(e.company_id,e.id)
           AND n.vat_base_centimes IS NOT NULL AND n.debit_centimes=x.vat_centimes
      JOIN public.ledger_entries event ON event.company_id=e.company_id AND event.source_type='expense'
           AND event.source_id=x.id AND event.source_event IN ('confirm','cancel')
      LEFT JOIN LATERAL (
        SELECT coalesce(sum(l.credit_centimes-l.debit_centimes),0) AS loss
        FROM public.ledger_entries f JOIN public.ledger_lines l ON (l.company_id,l.entry_id)=(f.company_id,f.id)
        WHERE f.company_id=x.company_id AND f.source_type='fiscal_expense' AND f.source_id=x.id
          AND f.source_event=event.source_event AND l.account_id=n.account_id
      ) booked ON true
     WHERE x.company_id=v_company AND (x.cash_fiscal_evidence->>'lost')::bigint>0
       AND (p_as_of IS NULL OR event.entry_date<=p_as_of)
       AND booked.loss<>(CASE WHEN event.source_event='confirm' THEN 1 ELSE -1 END)*(x.cash_fiscal_evidence->>'lost')::bigint;
    RETURN QUERY SELECT 'purchase_vat_cash_expense'::text, 'TVA sur dépenses en espèces : pertes et annulations'::text, 0::bigint, v_n, v_n, true;

    -- Information: expenses booked on the default account because their category is not mapped yet.
    SELECT count(*) INTO v_n
      FROM public.expenses x
     WHERE x.company_id = v_company AND x.status::text = 'confirmed' AND x.expense_date >= v_start
       AND (p_as_of IS NULL OR x.expense_date <= p_as_of)
       AND NOT EXISTS (SELECT 1 FROM public.ledger_account_rules r
                        WHERE r.company_id = x.company_id AND r.key = 'expense_default'
                          AND r.scope_type = 'expense_category' AND r.scope_id = x.category_id);
    RETURN QUERY SELECT 'expenses_on_default_account'::text, 'Dépenses sur le compte par défaut (catégorie non reliée)'::text, v_n, v_n, 0::bigint, false;
  END
  $$;
CREATE OR REPLACE FUNCTION app.ledger_checks_by_partner(p_kind text, p_as_of date DEFAULT NULL)
  RETURNS TABLE (partner_id uuid, partner_name text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_kind IS NULL OR p_kind NOT IN ('customer', 'supplier') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_kind = 'customer' THEN
      RETURN QUERY
        WITH docs AS (
          SELECT i.customer_id AS pid, sum(CASE WHEN i.kind = 'credit_note' THEN -i.ttc_centimes ELSE i.ttc_centimes END)::bigint AS v
            FROM public.invoices i
           WHERE i.company_id = v_company AND i.status = 'posted' AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT i.customer_id, -sum(h.amount_centimes)::bigint
            FROM public.invoice_holdbacks h
            JOIN public.invoices i ON i.company_id = h.company_id AND i.id = h.invoice_id
           WHERE h.company_id = v_company AND h.kind IN ('penalite', 'autre') AND i.status = 'posted' AND i.kind = 'invoice'
             AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT p.customer_id, -sum(p.amount_centimes)::bigint
            FROM public.payments p
            JOIN LATERAL (SELECT hh.status FROM public.payment_status_history hh
                           WHERE hh.company_id = p.company_id AND hh.payment_id = p.id AND (p_as_of IS NULL OR hh.on_day <= p_as_of)
                           ORDER BY hh.seq DESC LIMIT 1) st ON true
           WHERE p.company_id = v_company AND p.direction = 'in'
             AND (st.status::text IN ('cleared', 'deposited') OR (st.status::text = 'recorded' AND p.method::text <> 'lcn'))
           GROUP BY 1
          UNION ALL
          SELECT i.customer_id, -sum(w.amount_centimes)::bigint
            FROM public.ledger_vat_withholdings w
            JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
           WHERE w.company_id = v_company AND (p_as_of IS NULL OR w.withheld_on <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT i.customer_id, sum(w.amount_centimes)::bigint
            FROM public.ledger_vat_withholdings w
            JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
           WHERE w.company_id = v_company AND w.cancelled_on IS NOT NULL AND (p_as_of IS NULL OR w.cancelled_on <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT l.customer_id, sum(l.debit_centimes - l.credit_centimes)::bigint
            FROM public.ledger_lines l
            JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'manual'
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
           GROUP BY 1
        ), exp AS (
          SELECT d.pid, sum(d.v)::bigint AS v FROM docs d GROUP BY d.pid
        ), act AS (
          SELECT l.customer_id AS pid, sum(l.debit_centimes - l.credit_centimes)::bigint AS v
            FROM public.ledger_lines l
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
           GROUP BY 1
        )
        SELECT coalesce(e.pid, a.pid), c.name, coalesce(e.v, 0)::bigint, coalesce(a.v, 0)::bigint, (coalesce(a.v, 0) - coalesce(e.v, 0))::bigint
          FROM exp e
          FULL JOIN act a ON a.pid = e.pid
          LEFT JOIN public.customers c ON c.company_id = v_company AND c.id = coalesce(e.pid, a.pid)
         WHERE coalesce(e.v, 0) <> 0 OR coalesce(a.v, 0) <> 0
         ORDER BY abs(coalesce(a.v, 0) - coalesce(e.v, 0)) DESC, c.name;
    ELSE
      RETURN QUERY
        WITH docs AS (
          SELECT f.supplier AS pid,-f.amount AS v FROM app._cgi_supplier_ras(v_company,p_as_of) f
          UNION ALL
          SELECT s.supplier_id AS pid, sum(CASE WHEN s.kind = 'credit_note' THEN -s.total_centimes ELSE s.total_centimes END)::bigint AS v
            FROM public.supplier_invoices s
           WHERE s.company_id = v_company AND s.status = 'confirmed' AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT p.supplier_id, -sum(p.amount_centimes)::bigint
            FROM public.payments p
            JOIN LATERAL (SELECT hh.status FROM public.payment_status_history hh
                           WHERE hh.company_id = p.company_id AND hh.payment_id = p.id AND (p_as_of IS NULL OR hh.on_day <= p_as_of)
                           ORDER BY hh.seq DESC LIMIT 1) st ON true
           WHERE p.company_id = v_company AND p.direction = 'out'
             AND (st.status::text = 'cleared' OR (p.method::text = 'cheque' AND st.status::text IN ('recorded', 'deposited')))
           GROUP BY 1
          UNION ALL
          SELECT l.supplier_id, sum(l.credit_centimes - l.debit_centimes)::bigint
            FROM public.ledger_lines l
            JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin IN ('manual', 'accrual')
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
           GROUP BY 1
        ), exp AS (
          SELECT d.pid, sum(d.v)::bigint AS v FROM docs d GROUP BY d.pid
        ), act AS (
          SELECT l.supplier_id AS pid, sum(l.credit_centimes - l.debit_centimes)::bigint AS v
            FROM public.ledger_lines l
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
           GROUP BY 1
        )
        SELECT coalesce(e.pid, a.pid), c.name, coalesce(e.v, 0)::bigint, coalesce(a.v, 0)::bigint, (coalesce(a.v, 0) - coalesce(e.v, 0))::bigint
          FROM exp e
          FULL JOIN act a ON a.pid = e.pid
          LEFT JOIN public.suppliers c ON c.company_id = v_company AND c.id = coalesce(e.pid, a.pid)
         WHERE coalesce(e.v, 0) <> 0 OR coalesce(a.v, 0) <> 0
         ORDER BY abs(coalesce(a.v, 0) - coalesce(e.v, 0)) DESC, c.name;
    END IF;
  END
  $$;
ALTER FUNCTION app._cgi_ledger_lines(uuid,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_ledger_lines(uuid,text) FROM PUBLIC,app_user;
ALTER FUNCTION app._cgi_post_allocation(uuid,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_post_allocation(uuid,text) FROM PUBLIC,app_user;
ALTER FUNCTION app.tg_cgi_post_allocation() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_post_allocation() FROM PUBLIC,app_user;
ALTER FUNCTION app.tg_linked_certificate_cancel() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_linked_certificate_cancel() FROM PUBLIC,app_user;
ALTER FUNCTION app._cgi_supplier_ras(uuid,date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_supplier_ras(uuid,date) FROM PUBLIC,app_user;

-- Pre-2026 and pre-upgrade rows continue to use the filed-share reconstruction. New
-- settlements already have exact centimes per source line, including their assessed cash loss.
DO $install$
BEGIN
  IF to_regprocedure('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])') IS NULL THEN
    ALTER FUNCTION app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[]) RENAME TO _ledger_vat_historical_state;
  END IF;
END
$install$;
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
 SELECT h.r_kind,h.r_doc,h.r_pay,h.r_eff,h.r_rate,h.r_assets,coalesce(t.ht,h.r_base),coalesce(t.vat,h.r_vat),
   coalesce(t.lost,(e.cash_fiscal_evidence->>'lost')::bigint,h.r_lost),h.r_prorata,h.r_excluded,h.r_flag,h.aid,h.first_end,coalesce(t.ht,h.model_base),
   coalesce(t.vat,h.model_vat),coalesce(t.lost,h.model_lost),h.bill_basis,h.cash_excess
 FROM app._ledger_vat_historical_state(p_company,p_as_of,p_known_at,p_omit) h
 LEFT JOIN public.payment_allocations a ON (a.company_id,a.id)=(p_company,h.aid)
   AND NOT coalesce((a.fiscal_evidence->>'preserve_filed_split')::boolean,false)
 LEFT JOIN public.expenses e ON h.r_kind='expense' AND (e.company_id,e.id)=(p_company,h.r_doc)
 LEFT JOIN LATERAL (
   SELECT sum(x.ht)::bigint AS ht,sum(x.vat-x.excluded)::bigint AS vat,sum(x.lost)::bigint AS lost
   FROM jsonb_to_recordset(a.fiscal_evidence->'lines') x(rate_bp int,assets boolean,ht bigint,vat bigint,lost bigint,excluded bigint)
   WHERE x.rate_bp=h.r_rate AND x.assets=h.r_assets AND x.excluded=0
 ) t ON true;
END $$;
ALTER FUNCTION app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[]) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[]) FROM PUBLIC,app_user;
CREATE INDEX IF NOT EXISTS payment_allocations_fiscal_purchase ON public.payment_allocations(company_id) WHERE fiscal_evidence IS NOT NULL AND direction='out';
-- Absence marks a legacy filing. An empty receipt records that there were no new native ODs
-- to offset in the filing's snapshot, without changing the signed return.
CREATE TABLE IF NOT EXISTS app.vat_cash_loss_receipts (
  company_id uuid NOT NULL,
  return_id uuid NOT NULL,
  entry_ids uuid[] NOT NULL,
  offset_entry_id uuid,
  PRIMARY KEY (company_id,return_id),
  FOREIGN KEY (company_id,return_id) REFERENCES public.vat_returns(company_id,id),
  FOREIGN KEY (company_id,offset_entry_id) REFERENCES public.ledger_entries(company_id,id)
);
ALTER TABLE app.vat_cash_loss_receipts OWNER TO app_owner;
REVOKE ALL ON TABLE app.vat_cash_loss_receipts FROM PUBLIC,app_user;
ALTER TABLE app.vat_cash_loss_receipts ENABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS vat_cash_loss_receipts_immutable ON app.vat_cash_loss_receipts;
CREATE TRIGGER vat_cash_loss_receipts_immutable BEFORE UPDATE OR DELETE ON app.vat_cash_loss_receipts
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
DROP TRIGGER IF EXISTS vat_cash_loss_receipts_no_truncate ON app.vat_cash_loss_receipts;
CREATE TRIGGER vat_cash_loss_receipts_no_truncate BEFORE TRUNCATE ON app.vat_cash_loss_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();

-- Old preview returns have no receipt. Recover each account's actual suppression by
-- comparing its signed figures with the immutable filed journal. The first audit event
-- after filing gives the rule as it stood then, even if that rule was later deleted.
CREATE OR REPLACE FUNCTION app._cgi_filing_legacy_loss(p_company uuid,p_end date)
RETURNS TABLE(account_id uuid,delta bigint)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public AS $$
DECLARE recovered jsonb; valid boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM app.vat_cash_loss_receipts c WHERE c.company_id=p_company) THEN RETURN; END IF;
  WITH matched AS MATERIALIZED (
    SELECT r.id AS return_id,d.rate,d.assets,d.lost,d.excluded
      FROM public.vat_returns r
      CROSS JOIN LATERAL jsonb_to_recordset(r.deductions) d(kind text,doc uuid,pay uuid,rate int,assets boolean,lost bigint,excluded text)
     WHERE r.company_id=p_company AND r.period_end<p_end AND d.kind='bill'
       AND EXISTS (
         SELECT 1 FROM public.payment_allocations a
         JOIN public.ledger_entries e ON (e.company_id,e.source_id)=(a.company_id,a.id)
         JOIN public.ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id)
         WHERE a.company_id=p_company AND a.supplier_invoice_id=d.doc AND a.payment_id=d.pay
           AND e.source_type='fiscal_allocation' AND e.source_event='record' AND e.doc_date<=r.period_end
           AND l.vat_rate_bp=d.rate AND l.credit_centimes>0 AND l.label='TVA non déductible art. 106-II'
       )
  ), legacy AS MATERIALIZED (
    SELECT r.id,r.entry_id,r.declared_at,r.lines,a.audit_id
      FROM public.vat_returns r
      LEFT JOIN LATERAL (
        SELECT h.id AS audit_id FROM public.audit_log h
         WHERE h.company_id=r.company_id AND h.table_name='vat_returns' AND h.row_id=r.id::text AND h.action='insert'
         ORDER BY h.at,h.id LIMIT 1
      ) a ON true
     WHERE r.company_id=p_company AND EXISTS(SELECT 1 FROM matched m WHERE m.return_id=r.id)
  ), figure AS MATERIALIZED (
    SELECT r.id,r.declared_at,r.audit_id,x.side,x.line,x.vat_rate_bp AS rate,x.vat_centimes AS vat
      FROM legacy r CROSS JOIN LATERAL jsonb_to_recordset(r.lines)
        x(side text,line text,vat_rate_bp int,vat_centimes bigint)
     WHERE x.side IN ('deductible','lost') AND x.vat_centimes<>0
  ), parts AS (
    SELECT f.id,f.declared_at,f.audit_id,f.rate,
           CASE WHEN f.line LIKE '%assets' THEN 'vat_deductible_assets' ELSE 'vat_deductible' END AS key,
           -f.vat AS nominal,CASE WHEN f.line LIKE 'cash:%' THEN -1 ELSE 0 END AS cash_sign,f.line,f.rate AS figure_rate
      FROM figure f
    UNION ALL
    SELECT f.id,f.declared_at,f.audit_id,NULL,'vat_lost_charge',f.vat,
           CASE WHEN f.line LIKE 'cash:%' THEN 1 ELSE 0 END,f.line,f.rate FROM figure f WHERE f.side='lost'
  ), rule_keys AS (
    SELECT DISTINCT p.id,p.declared_at,p.audit_id,p.key,p.rate FROM parts p
  ), mapped AS (
    SELECT k.id,k.key,k.rate,h.account_id
      FROM rule_keys k LEFT JOIN LATERAL (
        WITH later AS (
          SELECT DISTINCT ON (a.row_id) a.row_id,a.old_row
            FROM public.audit_log a WHERE a.company_id=p_company AND a.table_name='ledger_account_rules'
             AND (CASE WHEN k.audit_id IS NULL THEN a.at>k.declared_at ELSE a.id>k.audit_id END)
             AND coalesce(a.new_row->>'key',a.old_row->>'key')=k.key
           ORDER BY a.row_id,CASE WHEN k.audit_id IS NULL THEN a.at END,a.id
        ), candidates AS (
          SELECT q.account_id,q.vat_rate_bp FROM public.ledger_account_rules q
           WHERE q.company_id=p_company AND q.key=k.key AND q.scope_type IS NULL
             AND NOT EXISTS(SELECT 1 FROM later j WHERE j.row_id=q.id::text)
          UNION ALL
          SELECT (j.old_row->>'account_id')::uuid,(j.old_row->>'vat_rate_bp')::int
            FROM later j WHERE j.old_row IS NOT NULL AND j.old_row->>'scope_type' IS NULL
        )
        SELECT CASE WHEN count(DISTINCT p.account_id)=1 THEN (array_agg(DISTINCT p.account_id))[1] END AS account_id
        FROM (
          SELECT c.account_id,rank() OVER (ORDER BY (c.vat_rate_bp IS NOT NULL) DESC) AS priority
          FROM candidates c WHERE c.vat_rate_bp IS NULL OR c.vat_rate_bp=k.rate
        ) p WHERE p.priority=1
      ) h ON true
  ), nominal AS (
    SELECT p.id,m.account_id,sum(p.nominal)::bigint AS balance
      FROM parts p JOIN mapped m ON m.id=p.id AND m.key=p.key AND m.rate IS NOT DISTINCT FROM p.rate
     GROUP BY p.id,m.account_id
  ), possible AS (
    SELECT p.id,h.account_id,
           coalesce(sum(least(0,m.lost*p.cash_sign)),0) AS min_offset,
           coalesce(sum(greatest(0,m.lost*p.cash_sign)),0) AS max_offset
      FROM parts p JOIN mapped h ON h.id=p.id AND h.key=p.key AND h.rate IS NOT DISTINCT FROM p.rate
      JOIN matched m ON m.return_id=p.id AND m.excluded IS NULL AND p.line='cash:'||CASE WHEN m.assets THEN 'assets' ELSE 'charges' END
       AND p.figure_rate=m.rate
     WHERE p.cash_sign<>0
     GROUP BY p.id,h.account_id
  ), actual AS (
    SELECT r.id,l.account_id,sum(l.debit_centimes-l.credit_centimes)::bigint AS balance
      FROM legacy r JOIN public.ledger_lines l ON l.company_id=p_company AND l.entry_id=r.entry_id
     WHERE l.label IN ('TVA déductible déclarée','TVA non déductible (plafond espèces / prorata)')
     GROUP BY r.id,l.account_id
  ), offsets AS (
    SELECT coalesce(n.id,a.id) AS return_id,coalesce(n.account_id,a.account_id) AS account_id,
           (coalesce(n.balance,0)-coalesce(a.balance,0))::bigint AS delta
      FROM nominal n FULL JOIN actual a ON (a.id,a.account_id)=(n.id,n.account_id)
     WHERE coalesce(n.balance,0)<>coalesce(a.balance,0)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('account_id',o.account_id,'delta',o.delta)),'[]'),
         coalesce(bool_and(o.account_id IS NOT NULL
           AND o.delta BETWEEN coalesce(p.min_offset,0) AND coalesce(p.max_offset,0)),true)
         AND NOT EXISTS (SELECT 1 FROM mapped m WHERE m.account_id IS NULL)
         AND NOT EXISTS (SELECT 1 FROM offsets j GROUP BY j.return_id HAVING sum(j.delta)<>0)
    INTO recovered,valid
    FROM offsets o LEFT JOIN possible p ON (p.id,p.account_id)=(o.return_id,o.account_id);
  IF NOT valid THEN RAISE EXCEPTION 'ledger_mismatch' USING DETAIL='cash_loss_history'; END IF;
  RETURN QUERY SELECT x.account_id,x.delta FROM jsonb_to_recordset(recovered) x(account_id uuid,delta bigint);
END $$;
ALTER FUNCTION app._cgi_filing_legacy_loss(uuid,date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_filing_legacy_loss(uuid,date) FROM PUBLIC,app_user;

-- Fiscal ODs already post cash losses before filing. Offset each new signed OD on its
-- actual accounts, independently of whether the relevé currently includes, excludes, or
-- has dropped the source. The filing itself can then post every signed figure unchanged.
CREATE OR REPLACE FUNCTION app._cgi_filing_cash_loss(p_company uuid,p_books_start date,p_end date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  WITH pending AS MATERIALIZED (
    SELECT e.id
      FROM public.ledger_entries e
     WHERE e.company_id=p_company AND e.source_type IN ('fiscal_expense','fiscal_allocation')
       AND e.doc_date BETWEEN p_books_start AND p_end
       AND EXISTS (SELECT 1 FROM public.ledger_lines l WHERE l.company_id=e.company_id AND l.entry_id=e.id
                     AND l.label='TVA non déductible art. 106-II')
       AND NOT EXISTS (SELECT 1 FROM app.vat_cash_loss_receipts c
                       WHERE c.company_id=p_company AND e.id=ANY(c.entry_ids))
  ), deltas AS (
    SELECT l.account_id,(l.credit_centimes-l.debit_centimes)::bigint AS delta
      FROM pending p JOIN public.ledger_lines l ON l.company_id=p_company AND l.entry_id=p.id
     WHERE l.label='TVA non déductible art. 106-II'
    UNION ALL
    SELECT f.account_id,f.delta FROM app._cgi_filing_legacy_loss(p_company,p_end) f
  ), movements AS (
    SELECT d.account_id,sum(d.delta)::bigint AS delta
      FROM deltas d GROUP BY d.account_id HAVING sum(d.delta)<>0
  )
  SELECT jsonb_build_object(
    'entries',coalesce((SELECT jsonb_agg(p.id ORDER BY p.id) FROM pending p),'[]'),
    'lines',coalesce((SELECT jsonb_agg(jsonb_build_object('account_id',m.account_id,'debit',greatest(m.delta,0),
      'credit',greatest(-m.delta,0),'label','TVA sur espèces déjà comptabilisée') ORDER BY m.account_id)
      FROM movements m),'[]'))
$$;
ALTER FUNCTION app._cgi_filing_cash_loss(uuid,date,date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_filing_cash_loss(uuid,date,date) FROM PUBLIC,app_user;

CREATE OR REPLACE FUNCTION app.declare_vat_return_once(p_event uuid, p_year integer, p_period integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET plan_cache_mode = force_custom_plan   -- the checks it runs must be planned for this company and date, never from a cached generic plan
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    s         public.ledger_settings;
    v_kind    text;
    v_start   date;
    v_end     date;
    v_decl    date;
    v_req     date;
    v_id      uuid := gen_random_uuid();
    v_entry   uuid;
    v_lines   jsonb := '[]'::jsonb;
    v_ras     jsonb;
    v_fig     jsonb;
    v_ded     jsonb;
    v_checkpoint jsonb;
    r         record;
    v_coll    bigint;
    v_dedt    bigint;
    v_code    text;
    v_lost    bigint;
    v_wh      bigint;
    v_used    bigint;
    v_due     bigint;
    v_credit  bigint;
    v_acc     uuid;
    v_lostacc uuid;
    v_cash_loss jsonb;
    v_cash_entry uuid;
  BEGIN
    PERFORM app.require_permission('periods.close');
    v_company := app.current_company_id();
    IF p_year IS NULL OR p_period IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_year, p_period)::text);
    v := app._event_begin(p_event, 'ledger_vat_declare', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_vat_declare:' || v_company::text, 41));
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = v_company FOR SHARE;
    IF NOT FOUND OR NOT s.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;
    v_kind := s.vat_period;
    v_start := app._ledger_vat_pstart(v_kind, p_year, p_period);
    v_end := app._ledger_vat_pend(v_kind, p_year, p_period);
    IF v_end < s.books_start THEN
      RAISE EXCEPTION 'invalid_transition';   -- before the first declarable period
    END IF;
    IF v_end > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    -- The settlement belongs to the last day of the period: that month must be open (even when there is nothing to post).
    IF EXISTS (SELECT 1 FROM public.fiscal_periods fp
                WHERE fp.company_id = v_company AND fp.start_date <= v_end AND fp.end_date >= v_end AND fp.status = 'locked') THEN
      RAISE EXCEPTION 'period_locked';
    END IF;
    v_decl := app._ledger_vat_declared_through(v_company);
    v_req := CASE WHEN v_decl IS NOT NULL THEN v_decl + 1
                  WHEN v_kind = 'quarterly' THEN date_trunc('quarter', s.books_start::timestamp)::date
                  ELSE date_trunc('month', s.books_start::timestamp)::date END;
    IF v_start <> v_req THEN
      RAISE EXCEPTION 'invalid_transition';   -- in order, once
    END IF;
    -- An irreversible tax step: refused while a blocking ledger check differs on the last day of the period (the month lock reads the
    -- same state). The view stays readable. Verdict final batch F1.
    v_code := app._ledger_mismatch_detail(v_end);
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = v_code;
    END IF;

    -- The figures and the relevé rows of the period, computed once (one cumulative pass).
    SELECT c.o_fig, c.o_ded, c.o_checkpoint, app._cgi_filing_cash_loss(v_company,s.books_start,v_end)
      INTO v_fig, v_ded, v_checkpoint, v_cash_loss
      FROM app._ledger_vat_compute_filing(v_company, p_year, p_period, v_kind, true) c;
    SELECT coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'collected'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'deductible'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'lost'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'withheld'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'credit_used'), 0), coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'due'), 0),
           coalesce(sum(x.vat_centimes) FILTER (WHERE x.line = 'credit'), 0)
      INTO v_coll, v_dedt, v_lost, v_wh, v_used, v_due, v_credit
      FROM jsonb_to_recordset(coalesce(v_fig, '[]'::jsonb)) AS x (side text, line text, vat_centimes bigint)
     WHERE x.side = 'total';

    -- Lines and relevé are read in two statements: refuse when a concurrent change made them disagree (security read L1 / verdict S2).
    -- Relevé net VAT (before the prorata) = deducted + VAT lost to the prorata.
    IF coalesce((SELECT sum(x.vat - x.lost) FROM jsonb_to_recordset(v_ded) AS x (vat bigint, lost bigint, excluded text) WHERE x.excluded IS NULL), 0)
       IS DISTINCT FROM
       coalesce((SELECT sum(x.vat_centimes) FROM jsonb_to_recordset(coalesce(v_fig, '[]'::jsonb)) AS x (side text, line text, vat_centimes bigint)
                  WHERE x.side = 'deductible' OR (x.side = 'lost' AND x.line LIKE 'prorata:%')), 0) THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = 'vat_releve';
    END IF;
    -- Independently reconcile per-account cash flows with the frozen fiscal figure.
    v_ras := app._ras_settlement(v_company,s.books_start,v_start,v_end);
    IF (SELECT coalesce(sum(x.credit-x.debit),0) FROM jsonb_to_recordset(v_ras) x(credit bigint,debit bigint)) <> v_wh THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL='ras_settlement';
    END IF;
    v_lines := v_ras;
    v_lostacc := (app._ledger_rule(v_company, 'vat_lost_charge')).account_id;
    FOR r IN SELECT x.side, x.line, x.vat_rate_bp AS rate, x.vat_centimes AS vat
               FROM jsonb_to_recordset(coalesce(v_fig, '[]'::jsonb)) AS x (side text, line text, vat_rate_bp integer, vat_centimes bigint)
              WHERE x.side IN ('collected', 'deductible', 'lost') AND x.vat_centimes <> 0 LOOP
      IF r.side = 'collected' THEN
        v_acc := (CASE WHEN r.line = 'advance' THEN app._ledger_rule(v_company, 'vat_on_advances')
                       ELSE app._ledger_rule(v_company, 'vat_collected', NULL, NULL, r.rate) END).account_id;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, 'debit', greatest(r.vat, 0), 'credit', greatest(-r.vat, 0),
                                                                    'label', 'TVA facturée déclarée'));
      ELSE
        v_acc := (app._ledger_rule(v_company,
                    CASE WHEN r.line LIKE '%assets' THEN 'vat_deductible_assets' ELSE 'vat_deductible' END, NULL, NULL, r.rate)).account_id;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, 'credit', greatest(r.vat, 0), 'debit', greatest(-r.vat, 0),
                                                                    'label', 'TVA déductible déclarée'));
        IF r.side = 'lost' THEN
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_lostacc, 'debit', greatest(r.vat, 0), 'credit', greatest(-r.vat, 0),
                                                                      'label', 'TVA non déductible (plafond espèces / prorata)'));
        END IF;
      END IF;
    END LOOP;
    IF v_used > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'vat_credit')).account_id,
                                                                  'credit', v_used, 'label', 'Crédit de TVA utilisé'));
    END IF;
    IF v_credit > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'vat_credit')).account_id,
                                                                  'debit', v_credit, 'label', 'Crédit de TVA à reporter'));
    END IF;
    IF v_due > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'vat_due')).account_id,
                                                                  'credit', v_due, 'label', 'TVA due'));
    END IF;
    v_entry := app._ledger_post(v_company, 'OD', v_end, v_end, 'vat', 'vat_return', v_id, 'declare',
                                'Déclaration de TVA ' || p_year::text || ' période ' || p_period::text, v_lines, 'refuse');

    INSERT INTO public.vat_returns (id, company_id, year, period_no, period_kind, period_start, period_end, regime, lines, deductions,
                                    collected_centimes, deductible_centimes, withheld_centimes, lost_centimes, credit_used_centimes,
                                    due_centimes, credit_centimes, entry_id, declared_by, ras_settlement)
    VALUES (v_id, v_company, p_year, p_period, v_kind, v_start, v_end, (app._ledger_vat_cfg(v_company, v_end)).vat_regime,
            coalesce((SELECT jsonb_agg(e) FROM jsonb_array_elements(coalesce(v_fig, '[]'::jsonb)) e WHERE e ->> 'side' <> 'total'), '[]'::jsonb),
            v_ded, v_coll, v_dedt, v_wh, v_lost, v_used, v_due, v_credit, v_entry, app.current_user_id(), v_ras);
    -- The signed return keeps its centralization entry. Reconcile prior cash ODs in a separate
    -- entry even if this period's fiscal figures were all zero.
    IF v_cash_loss->'lines' <> '[]'::jsonb THEN
      v_cash_entry := app._ledger_post(v_company,'OD',v_end,v_end,'vat','vat_cash_loss_receipt',v_id,'offset',
        'Rapprochement de la TVA sur espèces',v_cash_loss->'lines','refuse');
    END IF;
    INSERT INTO app.vat_cash_loss_receipts (company_id, return_id, entry_ids, offset_entry_id)
    VALUES (v_company, v_id, ARRAY(SELECT jsonb_array_elements_text(v_cash_loss->'entries')::uuid),v_cash_entry);
    INSERT INTO app.vat_deduction_checkpoints (company_id, period_end, return_id, allocations)
    VALUES (v_company, v_end, v_id, v_checkpoint);
    -- If the settlement itself turned a check red, nothing is recorded. Only the checks the settlement can move are read again (the
    -- two core rows, this area, the period rows): the full set ran green just before, under the same advisory lock (speed fix B).
    v_code := app._ledger_mismatch_detail_vat(v_end);
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = v_code;
    END IF;
    RETURN app._event_end(p_event, 'ledger_vat_declare', h, v_id);
  END
  $$;

-- Ledger off, a large cash settlement is not refused under Art. 193; the person who records it
-- still has to see the warning. Each money write (customer or supplier payment, allocation)
-- saves the flag once, keyed by its client event: a retry answers the value of the original
-- write, whatever was released or allocated since. The write ops keep answering { id } so a
-- browser built before this change still accepts the answer; the flag is read by its own op.
CREATE TABLE IF NOT EXISTS public.cgi_write_warnings (
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  client_event_id uuid NOT NULL,
  art_193         boolean NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, client_event_id)
);
ALTER TABLE public.cgi_write_warnings OWNER TO app_owner;
ALTER TABLE public.cgi_write_warnings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cgi_write_warnings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cgi_write_warnings_company ON public.cgi_write_warnings;
CREATE POLICY cgi_write_warnings_company ON public.cgi_write_warnings FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.cgi_write_warnings FROM PUBLIC;

-- _event_end inserts once, after all allocations of the write have been made. A replay
-- returns via _event_begin and never fires this trigger, including for legacy clients.
CREATE OR REPLACE FUNCTION app.tg_cgi_write_warning() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
BEGIN
  INSERT INTO public.cgi_write_warnings(company_id,client_event_id,art_193)
  SELECT NEW.company_id,NEW.client_event_id,coalesce(bool_or((a.fiscal_evidence->>'art_193_warning')::boolean),false)
  FROM public.payment_allocations a
  WHERE a.company_id=NEW.company_id AND
    CASE WHEN NEW.kind='payment_allocate' THEN a.id=NEW.result_id ELSE a.payment_id=NEW.result_id END
  ON CONFLICT (company_id,client_event_id) DO NOTHING;
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_cgi_write_warning() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_cgi_write_warning() FROM PUBLIC;
DROP TRIGGER IF EXISTS cgi_write_warning ON public.client_events;
CREATE TRIGGER cgi_write_warning AFTER INSERT ON public.client_events FOR EACH ROW
  WHEN (NEW.kind IN ('customer_payment','supplier_payment','payment_allocate')) EXECUTE FUNCTION app.tg_cgi_write_warning();

-- On preview installations the payment, its inline allocations and its client event were
-- created in one transaction. Separate allocation events identify later applications even
-- in a batch sharing the transaction's now(). A release never erases the allocation evidence.
WITH origin AS (
  SELECT e.company_id,e.client_event_id,a.fiscal_evidence AS proof FROM public.client_events e
  JOIN public.payment_allocations a ON (a.company_id,a.id)=(e.company_id,e.result_id)
  WHERE e.kind='payment_allocate'
  UNION ALL
  SELECT e.company_id,e.client_event_id,a.fiscal_evidence FROM public.client_events e
  JOIN public.payments p ON (p.company_id,p.id)=(e.company_id,e.result_id)
  JOIN public.payment_allocations a ON (a.company_id,a.payment_id)=(p.company_id,p.id) AND a.created_at=p.created_at
  WHERE e.kind IN ('customer_payment','supplier_payment') AND NOT EXISTS (
    SELECT FROM public.client_events separate WHERE separate.company_id=a.company_id
      AND separate.kind='payment_allocate' AND separate.result_id=a.id)
)
INSERT INTO public.cgi_write_warnings(company_id,client_event_id,art_193)
SELECT e.company_id,e.client_event_id,coalesce(bool_or(coalesce((o.proof->>'art_193_warning')::boolean,
  app._cgi_art193(o.proof->'terms'->>'method',(o.proof->>'document_total')::bigint,o.proof->'terms'))),false)
FROM public.client_events e LEFT JOIN origin o USING(company_id,client_event_id)
WHERE e.kind IN ('customer_payment','supplier_payment','payment_allocate')
GROUP BY e.company_id,e.client_event_id
-- A preview's first _noted retry could have cached a later allocation, or missed an inline
-- allocation that was already released. Repair only flags contradicted by the original write.
ON CONFLICT (company_id,client_event_id) DO UPDATE SET art_193=EXCLUDED.art_193
WHERE cgi_write_warnings.art_193 IS DISTINCT FROM EXCLUDED.art_193;

CREATE OR REPLACE FUNCTION app.record_customer_payment_noted(p_event uuid, p_customer uuid, p_method app.payment_method, p_amount bigint,
  p_paid_on date, p_instrument jsonb, p_register uuid, p_allocations jsonb) RETURNS uuid
  LANGUAGE sql VOLATILE SET search_path = app, public, pg_temp AS $$
    SELECT app.record_customer_payment_once(p_event, p_customer, p_method, p_amount, p_paid_on, p_instrument, p_register, p_allocations)
  $$;

CREATE OR REPLACE FUNCTION app.record_supplier_payment_noted(p_event uuid, p_supplier uuid, p_method app.payment_method, p_amount bigint,
  p_paid_on date, p_instrument jsonb, p_register uuid, p_allocations jsonb) RETURNS uuid
  LANGUAGE sql VOLATILE SET search_path = app, public, pg_temp AS $$
    SELECT app.record_supplier_payment_once(p_event, p_supplier, p_method, p_amount, p_paid_on, p_instrument, p_register, p_allocations)
  $$;

CREATE OR REPLACE FUNCTION app.allocate_payment_noted(p_event uuid, p_direction text, p_payment uuid, p_document uuid, p_amount bigint, p_fiscal jsonb)
  RETURNS uuid LANGUAGE sql VOLATILE SET search_path = app, public, pg_temp AS $$
    SELECT app.allocate_payment_once(p_event, p_direction, p_payment, p_document, p_amount, p_fiscal)
  $$;

-- The saved flag of one of the caller's own money writes (false when none was saved).
CREATE OR REPLACE FUNCTION app.payment_write_warning(p_event uuid) RETURNS TABLE (art_193_warning boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  BEGIN
    PERFORM app.require_any_permission(ARRAY['payments.record', 'supplier_payments.record']);
    RETURN QUERY SELECT coalesce((SELECT w.art_193 FROM public.cgi_write_warnings w
      JOIN public.client_events e ON (e.company_id, e.client_event_id) = (w.company_id, w.client_event_id)
     WHERE w.company_id = app.current_company_id() AND w.client_event_id = p_event AND e.user_id = app.current_user_id()), false);
  END $$;

DROP FUNCTION IF EXISTS app._cgi_note_warning(uuid,uuid,uuid);
ALTER FUNCTION app.record_customer_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.record_customer_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_customer_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) TO app_user;
ALTER FUNCTION app.record_supplier_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.record_supplier_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_supplier_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) TO app_user;
ALTER FUNCTION app.allocate_payment_noted(uuid, text, uuid, uuid, bigint, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.allocate_payment_noted(uuid, text, uuid, uuid, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.allocate_payment_noted(uuid, text, uuid, uuid, bigint, jsonb) TO app_user;
ALTER FUNCTION app.payment_write_warning(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payment_write_warning(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payment_write_warning(uuid) TO app_user;

-- The Checker uses the PO attachment rules from 0564 and the company legal card
-- from 0563. Supplier credit notes also keep the reason seen at the time of the request.
CREATE OR REPLACE FUNCTION app.request_supplier_invoice_check(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.supplier_invoices%ROWTYPE;
    v_hash text;
    v_id uuid;
    v_status app.check_status;
    v_rev integer;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF s.kind = 'opening' OR (s.photo_path IS NOT NULL AND (s.from_purchase_order OR NOT s.made_without_file)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_hash := app._supplier_invoice_content_hash(s.id);
    SELECT c.id, c.status INTO v_id, v_status FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = s.id
       AND c.snapshot ->> 'hash' = v_hash
     ORDER BY c.subject_rev DESC LIMIT 1;
    IF v_id IS NOT NULL THEN
      IF v_status IN ('waiting', 'approved') THEN
        RETURN v_id;
      END IF;
      IF v_status = 'rejected' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    SELECT coalesce(max(c.subject_rev), 0) + 1 INTO v_rev FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = s.id;
    RETURN app._open_text_check('supplier_invoice', s.id, v_rev,
      jsonb_build_object(
        'hash', v_hash, 'kind', s.kind, 'supplier_id', s.supplier_id,
        'credit_note_reason', CASE WHEN s.kind = 'credit_note' THEN coalesce((
          SELECT o.credit_note_reason FROM public.ledger_document_options o
           WHERE o.company_id = v_company AND o.target_type = 'supplier_invoice' AND o.target_id = s.id), 'return') END,
        'supplier_name', (SELECT x.name FROM public.suppliers x WHERE x.company_id = v_company AND x.id = s.supplier_id),
        'supplier_ref', s.supplier_ref, 'invoice_date', s.invoice_date, 'due_date', s.due_date,
        'total_centimes', s.total_centimes, 'vat_centimes', s.vat_centimes, 'file_attached', s.photo_path IS NOT NULL,
        'lines', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
                   'description', coalesce(l.description, i.name), 'qty', l.qty::text,
                   'unit_price_centimes', CASE WHEN l.qty > 0 AND l.line_total_centimes IS NOT NULL
                                               THEN round(l.line_total_centimes / l.qty)::bigint END,
                   'vat_centimes', l.vat_centimes, 'vat_rate_bp', l.vat_rate_bp, 'line_total_centimes', l.line_total_centimes)
                 ORDER BY l.position)
            FROM public.supplier_invoice_lines l
            LEFT JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
           WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id), '[]'::jsonb)));
  END
  $$;

CREATE OR REPLACE FUNCTION app.text_check_get(p_check_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    c public.text_checks%ROWTYPE;
    s public.supplier_invoices%ROWTYPE;
    d public.company_legal_details%ROWTYPE;
    v_bill jsonb;
    v_company_legal jsonb;
    v_proposed_by_name text;
  BEGIN
    PERFORM app.require_permission('text.check');
    v_company := app.current_company_id();
    SELECT * INTO c FROM public.text_checks x WHERE x.company_id = v_company AND x.id = p_check_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF c.subject_type = 'supplier_invoice' THEN
      SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = c.subject_id;
      IF FOUND THEN
        SELECT u.display_name INTO v_proposed_by_name FROM public.users u WHERE u.id = s.proposed_by;
        v_bill := jsonb_build_object(
          'id', s.id, 'kind', s.kind, 'status', s.status,
          'supplierName', (SELECT x.name FROM public.suppliers x WHERE x.company_id = v_company AND x.id = s.supplier_id),
          'supplierRef', s.supplier_ref, 'invoiceDate', s.invoice_date, 'dueDate', s.due_date,
          'totalCentimes', s.total_centimes, 'vatCentimes', s.vat_centimes, 'fileAttached', s.photo_path IS NOT NULL,
          'proposedBy', s.proposed_by, 'proposedByName', v_proposed_by_name,
          'contentChanged', (c.snapshot ->> 'hash') IS DISTINCT FROM app._supplier_invoice_content_hash(s.id),
          'lines', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                     'position', l.position, 'description', coalesce(l.description, i.name), 'qty', l.qty::text,
                     'unitPriceCentimes', CASE WHEN l.qty > 0 AND l.line_total_centimes IS NOT NULL
                                               THEN round(l.line_total_centimes / l.qty)::bigint END,
                     'vatCentimes', l.vat_centimes, 'vatRateBp', l.vat_rate_bp, 'lineTotalCentimes', l.line_total_centimes)
                   ORDER BY l.position)
              FROM public.supplier_invoice_lines l
              LEFT JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
             WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id), '[]'::jsonb));
        IF s.kind = 'credit_note' THEN
          v_bill := v_bill || jsonb_build_object('creditNoteReason', coalesce((
            SELECT o.credit_note_reason FROM public.ledger_document_options o
             WHERE o.company_id = v_company AND o.target_type = 'supplier_invoice' AND o.target_id = s.id), 'return'));
          IF c.snapshot ->> 'credit_note_reason' IS NOT NULL THEN
            v_bill := v_bill || jsonb_build_object('requestedCreditNoteReason', c.snapshot ->> 'credit_note_reason');
          END IF;
        END IF;
      END IF;
    ELSIF c.subject_type = 'company_legal' THEN
      SELECT * INTO d FROM public.company_legal_details x WHERE x.company_id = v_company;
      v_company_legal := jsonb_build_object(
        'legalRev', coalesce(d.legal_rev, 0),
        'contentChanged', coalesce(d.legal_rev, 0) IS DISTINCT FROM c.subject_rev,
        'asked', jsonb_build_object(
          'legalName', c.snapshot ->> 'legal_name',
          'legalForm', c.snapshot ->> 'legal_form',
          'capitalText', c.snapshot ->> 'capital_text',
          'ice', c.snapshot ->> 'ice',
          'taxId', c.snapshot ->> 'tax_id',
          'tradeRegister', c.snapshot ->> 'trade_register',
          'tradeRegisterCity', c.snapshot ->> 'trade_register_city',
          'professionalTax', c.snapshot ->> 'professional_tax',
          'cnssNumber', c.snapshot ->> 'cnss_number',
          'address', c.snapshot ->> 'address',
          'city', c.snapshot ->> 'city',
          'phone', c.snapshot ->> 'phone',
          'email', c.snapshot ->> 'email',
          'bankName', c.snapshot ->> 'bank_name',
          'bankAccount', c.snapshot ->> 'bank_account'
        ),
        'current', jsonb_build_object(
          'legalName', d.legal_name,
          'legalForm', d.legal_form,
          'capitalText', d.capital_text,
          'ice', d.ice,
          'taxId', d.tax_id,
          'tradeRegister', d.trade_register,
          'tradeRegisterCity', d.trade_register_city,
          'professionalTax', d.professional_tax,
          'cnssNumber', d.cnss_number,
          'address', d.address,
          'city', d.city,
          'phone', d.phone,
          'email', d.email,
          'bankName', d.bank_name,
          'bankAccount', d.bank_account
        )
      );
    END IF;
    RETURN jsonb_build_object(
      'id', c.id, 'subjectType', c.subject_type, 'subjectId', c.subject_id, 'subjectRev', c.subject_rev,
      'status', c.status, 'requestedBy', c.requested_by,
      'requestedByName', (SELECT u.display_name FROM public.users u WHERE u.id = c.requested_by),
      'requestedAt', c.requested_at, 'decidedBy', c.decided_by,
      'decidedByName', (SELECT u.display_name FROM public.users u WHERE u.id = c.decided_by),
      'decidedAt', c.decided_at,
      'selfApproved', c.decided_by IS NOT NULL
                      AND (c.decided_by = c.requested_by OR (c.subject_type = 'supplier_invoice' AND c.decided_by = s.proposed_by)),
      'bill', v_bill,
      'companyLegal', v_company_legal);
  END
  $$;

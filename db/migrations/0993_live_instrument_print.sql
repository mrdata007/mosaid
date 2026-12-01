-- B4: a committed live PDF consumes one physical leaf, even if the response is lost.
ALTER TABLE public.instrument_leaves
  ADD COLUMN print_answer text CHECK (print_answer IN ('ok','nothing_out','spoiled','lost')),
  ADD COLUMN print_answered_at timestamptz,
  ADD COLUMN print_answered_by uuid,
  ADD COLUMN reprint_reason text CHECK (length(btrim(reprint_reason)) BETWEEN 1 AND 500),
  ADD CHECK ((print_answer IS NULL)=(print_answered_at IS NULL) AND (print_answer IS NULL)=(print_answered_by IS NULL)),
  ADD FOREIGN KEY (company_id,print_answered_by) REFERENCES public.memberships(company_id,user_id);
CREATE UNIQUE INDEX print_jobs_one_live_leaf ON public.print_jobs(company_id,leaf_id) WHERE leaf_id IS NOT NULL;

-- The API binds the verified customer session hash inside this transaction. Recheck the
-- session in the database, including tenant, user, device, expiry and the 0410 sliding PIN window.
CREATE FUNCTION app._cheque_pin() RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.sessions s
      WHERE s.token_hash=nullif(current_setting('app.cheque_session_hash',true),'')
        AND (s.company_id,s.user_id,s.device_id)=(app.current_company_id(),app.current_user_id(),app.current_device_id())
        AND NOT s.shared AND s.revoked_at IS NULL AND s.expires_at>now() AND s.pin_verified_at IS NOT NULL
        AND greatest(s.pin_verified_at,s.step_up_renewed_at)>=now()-interval '60 minutes') THEN
    RAISE EXCEPTION 'pin_required';
  END IF;
  PERFORM auth.renew_step_up(current_setting('app.cheque_session_hash',true));
END $$;

CREATE FUNCTION app._cheque_photo(p_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  IF p_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.files f WHERE f.company_id=app.current_company_id() AND f.id=p_id
    AND f.kind='document' AND f.mime IN ('image/jpeg','image/png','image/webp')
    AND (app.has_permission('purchases.view') OR app.has_permission('sales.view') OR app.has_permission('expenses.view'))) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
END $$;

-- FOR SHARE needs an UPDATE policy as well as 0991's SELECT policy. Its false WITH CHECK
-- allows authorized issuers to lock the active account, while writes still need 0262's bank policy.
CREATE POLICY cheque_account_lock ON public.bank_accounts FOR UPDATE TO app_owner
  USING (company_id=(SELECT app.current_company_id()) AND (SELECT app.has_permission('cheques.issue'))) WITH CHECK (false);

-- All transitions take the same book -> paper -> current leaf locks as prepare/cancel.
CREATE FUNCTION app._cheque_lock_paper(p_id uuid) RETURNS public.issued_instruments
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); b uuid; i public.issued_instruments;
BEGIN
  SELECT book_id INTO b FROM public.issued_instruments WHERE (company_id,id)=(c,p_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM id FROM public.instrument_books WHERE (company_id,id)=(c,b) FOR UPDATE;
  SELECT * INTO STRICT i FROM public.issued_instruments WHERE (company_id,id)=(c,p_id) FOR UPDATE;
  IF i.book_id<>b THEN RAISE EXCEPTION 'stale'; END IF;
  PERFORM id FROM public.instrument_leaves WHERE (company_id,id)=(c,i.leaf_id) FOR UPDATE;
  RETURN i;
END $$;

CREATE FUNCTION app._cheque_check_book(i public.issued_instruments) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.instrument_books b JOIN public.bank_accounts a ON (a.company_id,a.id)=(b.company_id,b.bank_account_id)
   WHERE (b.company_id,b.id)=(i.company_id,i.book_id) AND b.status<>'closed' AND a.active FOR SHARE OF a;
  IF NOT FOUND THEN RAISE EXCEPTION 'instrument_unavailable'; END IF;
END $$;

CREATE FUNCTION app._cheque_supplier_payment(i public.issued_instruments,p_number text,p_day date) RETURNS uuid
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
    PERFORM app._allocate(payment,a.document_id,a.amount_centimes,a.fiscal);
  END LOOP;
  RETURN payment;
END $$;

CREATE FUNCTION app._cheque_retire(i public.issued_instruments,p_answer text,p_reason text,p_photo uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  IF p_answer NOT IN ('nothing_out','spoiled','lost') OR nullif(btrim(p_reason),'') IS NULL OR length(btrim(p_reason))>500 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  PERFORM app._cheque_photo(p_photo);
  UPDATE public.instrument_leaves SET state=CASE WHEN p_answer='lost' THEN 'lost' ELSE 'spoiled' END,
    spoiled_reason=btrim(p_reason),spoiled_at=now(),spoiled_by=app.current_user_id(),photo_file_id=p_photo,
    print_answer=coalesce(print_answer,p_answer),print_answered_at=coalesce(print_answered_at,now()),
    print_answered_by=coalesce(print_answered_by,app.current_user_id())
    WHERE company_id=i.company_id AND id=i.leaf_id AND issued_instrument_id=i.id AND state IN ('printing','printed');
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_transition'; END IF;
END $$;

CREATE FUNCTION app.instrument_live_begin(p_id uuid,p_profile uuid,p_number text,p_previous uuid,p_reason text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE i public.issued_instruments; leaf public.instrument_leaves; old_job uuid; job uuid;
  reason text:=nullif(btrim(p_reason),'');
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  PERFORM app._cheque_pin();
  i:=app._cheque_lock_paper(p_id);
  PERFORM app._cheque_check_book(i);
  IF i.state NOT IN ('prepared','printed') OR i.handwritten THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF i.kind='cheque' AND i.issue_date>app.today() THEN RAISE EXCEPTION 'cheque_future_date'; END IF;
  IF i.leaf_id IS NOT NULL THEN
    SELECT * INTO STRICT leaf FROM public.instrument_leaves WHERE (company_id,id)=(i.company_id,i.leaf_id);
    SELECT id INTO old_job FROM public.print_jobs WHERE (company_id,leaf_id)=(i.company_id,i.leaf_id);
  END IF;
  IF old_job IS DISTINCT FROM p_previous THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF p_previous IS NOT NULL THEN
    IF reason IS NULL OR length(reason)>500 THEN RAISE EXCEPTION 'reprint_reason_required'; END IF;
    IF leaf.state='printed' THEN PERFORM app._cheque_retire(i,'spoiled',reason,NULL);
    ELSIF leaf.state NOT IN ('spoiled','lost') THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  ELSIF p_reason IS NOT NULL THEN RAISE EXCEPTION 'invalid_event';
  END IF;
  IF i.leaf_id IS NULL OR p_previous IS NOT NULL THEN
    SELECT * INTO leaf FROM public.instrument_leaves WHERE company_id=i.company_id AND book_id=i.book_id AND state='free'
      ORDER BY number COLLATE "C" LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'instrument_unavailable'; END IF;
    UPDATE public.instrument_leaves SET state='reserved',issued_instrument_id=i.id,reprint_reason=reason WHERE id=leaf.id;
    UPDATE public.issued_instruments SET state='prepared',leaf_id=leaf.id WHERE id=i.id;
  ELSIF leaf.state<>'reserved' OR leaf.sent_to_printer THEN RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF leaf.number IS DISTINCT FROM p_number THEN RAISE EXCEPTION 'instrument_unavailable'; END IF;

  -- Run the actual supplier recorder and its fiscal/allocation triggers, including multi-bill RAS, in a
  -- rolled-back subtransaction. Only the handover can retain a payment, payment number or journal entry.
  IF i.supplier_id IS NOT NULL THEN
    -- Retain the bill and fiscal-month locks when the validation savepoint rolls back.
    PERFORM app._cgi_lock_document_months(i.company_id,i.supplier_id,'out',app.today(),ARRAY(
      SELECT document_id FROM public.issued_instrument_allocations WHERE company_id=i.company_id AND issued_instrument_id=i.id AND NOT released ORDER BY document_id));
    BEGIN
      PERFORM app._cheque_supplier_payment(i,leaf.number,app.today());
      RAISE EXCEPTION USING ERRCODE='P4903',MESSAGE='completed print validation';
    EXCEPTION WHEN SQLSTATE 'P4903' THEN NULL;
    END;
  END IF;
  UPDATE public.instrument_leaves SET state='printing' WHERE id=leaf.id;
  job:=app._instrument_live_job(i.id,p_profile);
  UPDATE public.issued_instruments SET words_text=(SELECT snapshot#>>'{paper,words}' FROM public.print_jobs WHERE id=job) WHERE id=i.id;
  PERFORM app._cheque_refresh_book(i.company_id,i.book_id);
  RETURN job;
END $$;

CREATE FUNCTION app.instrument_print_answer(p_job uuid,p_answer text,p_reason text,p_photo uuid,p_received_hash text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE j public.print_jobs; i public.issued_instruments; l public.instrument_leaves;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  SELECT * INTO j FROM public.print_jobs WHERE company_id=app.current_company_id() AND id=p_job AND leaf_id IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF p_answer IN ('nothing_out','spoiled','lost') THEN PERFORM app._cheque_pin(); END IF;
  i:=app._cheque_lock_paper(j.issued_instrument_id);
  SELECT * INTO STRICT l FROM public.instrument_leaves WHERE (company_id,id)=(j.company_id,j.leaf_id);
  -- The history exposes the job ID, never the delivery proof. Only a client that received the PDF can answer OK.
  IF p_answer='ok' AND (p_received_hash IS NULL OR p_received_hash IS DISTINCT FROM j.sha256) THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF p_answer='ok' AND l.print_answer='ok' THEN RETURN; END IF;
  IF l.state IN ('spoiled','lost') AND l.spoiled_reason=btrim(p_reason) AND l.photo_file_id IS NOT DISTINCT FROM p_photo
     AND (l.print_answer=p_answer OR (l.print_answer='ok' AND l.state=p_answer)) THEN RETURN; END IF;
  IF j.sha256 IS NULL OR i.leaf_id IS DISTINCT FROM j.leaf_id OR i.state NOT IN ('prepared','printed') THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF p_answer='ok' THEN
    IF l.state<>'printing' OR p_reason IS NOT NULL OR p_photo IS NOT NULL THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    UPDATE public.instrument_leaves SET state='printed',print_answer='ok',print_answered_by=app.current_user_id(),print_answered_at=now() WHERE id=l.id;
    UPDATE public.issued_instruments SET state='printed',printed_at=now(),printed_by=app.current_user_id() WHERE id=i.id;
  ELSIF p_answer IN ('nothing_out','spoiled','lost') THEN
    IF l.state='printed' AND p_answer='nothing_out' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    PERFORM app._cheque_retire(i,p_answer,p_reason,p_photo);
  ELSE RAISE EXCEPTION 'invalid_event';
  END IF;
END $$;

CREATE FUNCTION app.instrument_print_history(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE i public.issued_instruments;
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  SELECT * INTO i FROM public.issued_instruments WHERE (company_id,id)=(app.current_company_id(),p_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('jobId',j.id,'number',l.number,'state',l.state,'answer',l.print_answer,
    'reason',l.spoiled_reason,'photoFileId',l.photo_file_id,'reprintReason',j.reprint_reason,'current',i.leaf_id=l.id)
    ORDER BY j.requested_at,j.id),'[]'::jsonb) FROM public.print_jobs j JOIN public.instrument_leaves l
    ON (l.company_id,l.id)=(j.company_id,j.leaf_id) WHERE (j.company_id,j.issued_instrument_id)=(i.company_id,i.id));
END $$;

-- Inherited functions with B4 transitions.
CREATE OR REPLACE FUNCTION app._cheque_refresh_book(p_company uuid,p_book uuid) RETURNS void
  LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, public, pg_temp AS $$
  WITH remaining AS (SELECT CASE WHEN EXISTS
    (SELECT 1 FROM public.instrument_leaves l WHERE l.company_id=p_company AND l.book_id=p_book AND l.state='free')
    THEN 'active' ELSE 'finished' END AS status)
  UPDATE public.instrument_books b SET status=r.status FROM remaining r
   WHERE b.company_id=p_company AND b.id=p_book AND b.status<>'closed' AND b.status<>r.status
$$;

CREATE OR REPLACE FUNCTION app._instrument_leaf_transition() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (NEW.id,NEW.company_id,NEW.book_id,NEW.number,NEW.bank_account_id,NEW.kind,NEW.series)
       IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.book_id,OLD.number,OLD.bank_account_id,OLD.kind,OLD.series) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF OLD.state IN ('used','spoiled','lost') AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'immutable_row'; END IF;
  IF OLD.print_answer IS NOT NULL AND (OLD.print_answer,OLD.print_answered_at,OLD.print_answered_by)
      IS DISTINCT FROM (NEW.print_answer,NEW.print_answered_at,NEW.print_answered_by) THEN RAISE EXCEPTION 'immutable_row'; END IF;
  IF OLD.state<>'free' AND NEW.reprint_reason IS DISTINCT FROM OLD.reprint_reason THEN RAISE EXCEPTION 'immutable_row'; END IF;
  NEW.sent_to_printer := OLD.sent_to_printer OR NEW.state IN ('printing','printed','used');
  IF NEW.state <> OLD.state AND NOT (
       (OLD.state = 'free' AND NEW.state IN ('reserved','used','spoiled','lost'))
    OR (OLD.state = 'reserved' AND NEW.state IN ('printing','used','spoiled','lost'))
    OR (OLD.state = 'reserved' AND NEW.state = 'free' AND NOT OLD.sent_to_printer)
    OR (OLD.state = 'printing' AND NEW.state IN ('printed','spoiled','lost'))
    OR (OLD.state = 'printed' AND NEW.state IN ('used','spoiled','lost'))
  ) THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF OLD.issued_instrument_id IS NOT NULL AND NEW.issued_instrument_id IS DISTINCT FROM OLD.issued_instrument_id
     AND NOT (OLD.state='reserved' AND NEW.state='free' AND NOT OLD.sent_to_printer) THEN
    RAISE EXCEPTION 'instrument_unavailable';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app._instrument_live_job(p_paper uuid,p_profile uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); i public.issued_instruments; p public.printer_profiles; l public.instrument_layouts;
  paper jsonb; job uuid;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  SELECT * INTO i FROM public.issued_instruments WHERE company_id=c AND id=p_paper FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF i.state<>'prepared' OR i.handwritten OR NOT EXISTS (SELECT 1 FROM public.instrument_leaves
      WHERE company_id=c AND book_id=i.book_id AND id=i.leaf_id AND issued_instrument_id=i.id AND state='printing' FOR UPDATE)
    THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF i.words_lang='ar' AND NOT app.cheque_words_ar_confirmed() THEN RAISE EXCEPTION 'arabic_words_unconfirmed'; END IF;
  SELECT pp.* INTO p FROM public.printer_profiles pp JOIN public.bank_accounts a ON a.company_id=pp.company_id
    AND a.id=i.bank_account_id AND a.active
    WHERE pp.company_id=c AND pp.id=p_profile AND pp.kind=i.kind
      AND pp.scale_ok_at IS NOT NULL AND pp.position_leaf_ok_at IS NOT NULL
      AND pp.accounts->>a.id::text=encode(sha256(a.rib_enc),'hex') FOR SHARE OF pp;
  IF NOT FOUND THEN RAISE EXCEPTION 'profile_uncalibrated'; END IF;
  l:=app._instrument_layout(i.kind,p.bank_scope);
  IF l.id IS DISTINCT FROM p.layout_id THEN RAISE EXCEPTION 'profile_uncalibrated'; END IF;
  paper:=jsonb_build_object('kind',i.kind,'lang',i.words_lang,'amountCentimes',i.amount_centimes,
    'arabicWordsConfirmed',i.words_lang='ar' AND app.cheque_words_ar_confirmed(),
    'words',app.cheque_amount_in_words(i.amount_centimes,i.words_lang),'payee',i.payee_name,'place',i.place,
    'issueDate',i.issue_date,'dueDate',i.due_date,'drawerName',i.drawer_name,'drawerAddress',i.drawer_address,'cause',i.cause);
  -- A replacement preserves the original paper, including the spelling frozen before a later speller change.
  IF i.words_text IS NOT NULL THEN paper:=jsonb_set(paper,'{words}',to_jsonb(i.words_text)); END IF;
  INSERT INTO public.print_jobs(company_id,issued_instrument_id,leaf_id,book_id,layout_id,layout_version,printer_profile_id,
    profile_revision,snapshot,result,requested_by,reprint_reason)
    VALUES(c,i.id,i.leaf_id,i.book_id,l.id,l.version,p.id,p.revision,
      jsonb_build_object('layout',l.layout,'profile',p.settings,'paper',paper,'mode','live','deliveryId',gen_random_uuid()),'pending',app.current_user_id(),
      (SELECT f.reprint_reason FROM public.instrument_leaves f WHERE (f.company_id,f.id)=(c,i.leaf_id)))
    RETURNING id INTO job;
  RETURN job;
END $$;

CREATE OR REPLACE FUNCTION app._print_job_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  IF OLD.leaf_id IS NOT NULL AND OLD.sha256 IS NOT NULL THEN RAISE EXCEPTION 'immutable_row'; END IF;
  IF (to_jsonb(OLD)-ARRAY['result','sha256','answered_by','answered_at']) IS DISTINCT FROM
      (to_jsonb(NEW)-ARRAY['result','sha256','answered_by','answered_at'])
     OR (OLD.sha256 IS NOT NULL AND NEW.sha256 IS DISTINCT FROM OLD.sha256)
     OR (OLD.answered_at IS NOT NULL AND NEW IS DISTINCT FROM OLD)
     OR (OLD.result<>NEW.result AND (OLD.result<>'pending' OR NEW.result NOT IN ('ok','nothing_out','spoiled')))
    THEN RAISE EXCEPTION 'immutable_row'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.issued_cancel(p_id uuid,p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE c uuid := app.current_company_id(); old_book uuid; i public.issued_instruments; l public.instrument_leaves;
        reason text := nullif(btrim(p_reason),'');
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  IF char_length(reason)>500 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  SELECT d.book_id INTO old_book FROM public.issued_instruments d WHERE d.company_id=c AND d.id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM b.id FROM public.instrument_books b WHERE b.company_id=c AND b.id=old_book FOR UPDATE;
  SELECT d.* INTO STRICT i FROM public.issued_instruments d WHERE d.company_id=c AND d.id=p_id FOR UPDATE;
  IF i.state='cancelled' AND i.cancel_reason IS NOT DISTINCT FROM reason THEN RETURN; END IF;
  IF i.state NOT IN ('prepared','printed') OR i.book_id<>old_book THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF i.leaf_id IS NOT NULL THEN
    SELECT x.* INTO STRICT l FROM public.instrument_leaves x WHERE x.company_id=c AND x.id=i.leaf_id FOR UPDATE;
    IF l.state NOT IN ('reserved','printed','lost','spoiled') OR l.issued_instrument_id IS DISTINCT FROM i.id THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    IF l.state='printed' OR l.sent_to_printer THEN
      -- Cancelling a pristine draft is free. Giving up a leaf already sent to the printer records why it was spoiled.
      PERFORM app._cheque_pin();
      IF reason IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
      UPDATE public.instrument_leaves SET state='spoiled',spoiled_reason=reason,spoiled_by=app.current_user_id(),spoiled_at=now()
       WHERE company_id=c AND id=l.id AND state NOT IN ('spoiled','lost');
    ELSE
      UPDATE public.instrument_leaves SET state='free',issued_instrument_id=NULL WHERE company_id=c AND id=l.id;
      i.leaf_id := NULL;
    END IF;
  END IF;
  PERFORM d.id FROM public.supplier_invoices d JOIN public.issued_instrument_allocations a ON (a.company_id,a.document_id)=(d.company_id,d.id)
   WHERE a.company_id=c AND a.issued_instrument_id=i.id AND NOT a.released ORDER BY d.id FOR UPDATE OF d;
  UPDATE public.issued_instruments SET state='cancelled',leaf_id=i.leaf_id,cancelled_by=app.current_user_id(),cancelled_at=now(),cancel_reason=reason
   WHERE company_id=c AND id=i.id;
  PERFORM app._cheque_refresh_book(c,old_book);
END $$;

CREATE OR REPLACE FUNCTION app._issued_summary(i public.issued_instruments, p_leaf_number text) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('id',i.id,'kind',i.kind,'bookId',i.book_id,'leafId',i.leaf_id,'leafNumber',p_leaf_number,
    'bankAccountId',i.bank_account_id,'supplierId',i.supplier_id,'expenseId',i.expense_id,'payeeName',i.payee_name,
    'amountCentimes',i.amount_centimes,'wordsLang',i.words_lang,'place',i.place,'issueDate',i.issue_date,'dueDate',i.due_date,
    'state',i.state,'handwritten',i.handwritten,'outcome',coalesce(i.outcome,
      CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END),
    'outcomeOn',coalesce(i.outcome_on,CASE WHEN p.status IN ('cleared','bounced','cancelled') THEN p.status_changed_on END))
    FROM (SELECT 1) anchor LEFT JOIN public.payments p ON (p.company_id,p.id)=(i.company_id,i.payment_id)
$$;

CREATE OR REPLACE FUNCTION app.issued_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE i public.issued_instruments; leaf_number text; allocations jsonb;
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  SELECT d.* INTO i FROM public.issued_instruments d WHERE d.company_id=app.current_company_id() AND d.id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT l.number INTO leaf_number FROM public.instrument_leaves l WHERE (l.company_id,l.id)=(i.company_id,i.leaf_id);
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'documentId',a.document_id,'amountCentimes',a.amount_centimes,'grossCentimes',a.gross_centimes,
      'fiscal',jsonb_strip_nulls(jsonb_build_object('grossCentimes',a.fiscal->'gross_centimes',
        'certificateRef',a.fiscal->'certificate_ref','cashException',a.fiscal->'cash_exception',
        'exceptionReference',a.fiscal->'exception_reference','betweenTraders',a.fiscal->'between_traders')))
      ORDER BY a.document_id),'[]') INTO allocations
    FROM public.issued_instrument_allocations a WHERE a.company_id=i.company_id AND a.issued_instrument_id=i.id AND NOT a.released;
  RETURN app._issued_summary(i,leaf_number) || jsonb_build_object('cause',i.cause,'drawerName',i.drawer_name,
    'drawerAddress',i.drawer_address,'wordsText',i.words_text,'paymentId',i.payment_id,'allocations',allocations,
    'preparedBy',i.prepared_by,'preparedAt',i.prepared_at,'cancelledBy',i.cancelled_by,
    'cancelledAt',i.cancelled_at,'cancelReason',i.cancel_reason,'givenTo',i.given_to,
    'rejectReason',i.reject_reason,'noticeReceivedOn',i.notice_received_on);
END $$;

CREATE FUNCTION app._issued_state_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state='prepared' AND NEW.state IN ('printed','cancelled'))
    OR (OLD.state='prepared' AND NEW.state='given' AND NEW.handwritten)
    OR (OLD.state='printed' AND NEW.state IN ('given','cancelled'))
    OR (OLD.state='printed' AND NEW.state='prepared' AND NEW.leaf_id IS DISTINCT FROM OLD.leaf_id
        AND EXISTS (SELECT 1 FROM public.instrument_leaves WHERE (company_id,id)=(OLD.company_id,OLD.leaf_id) AND state IN ('lost','spoiled'))))
    THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF OLD.state IN ('given','cancelled') AND (to_jsonb(NEW)-ARRAY['outcome','outcome_on','reject_reason','notice_received_on'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['outcome','outcome_on','reject_reason','notice_received_on']) THEN RAISE EXCEPTION 'immutable_row'; END IF;
  IF OLD.words_text IS NOT NULL AND (NEW.book_id,NEW.kind,NEW.payee_name,NEW.amount_centimes,NEW.words_lang,NEW.words_text,
    NEW.place,NEW.issue_date,NEW.due_date,NEW.supplier_id,NEW.expense_id,NEW.cause,NEW.drawer_name,NEW.drawer_address)
    IS DISTINCT FROM (OLD.book_id,OLD.kind,OLD.payee_name,OLD.amount_centimes,OLD.words_lang,OLD.words_text,OLD.place,OLD.issue_date,
    OLD.due_date,OLD.supplier_id,OLD.expense_id,OLD.cause,OLD.drawer_name,OLD.drawer_address) THEN RAISE EXCEPTION 'immutable_row'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER issued_state_transition BEFORE UPDATE ON public.issued_instruments FOR EACH ROW EXECUTE FUNCTION app._issued_state_transition();

-- clientEventId covers both the payment and the physical handover. A handwritten declaration
-- uses the same saved paper, allocation validation and next-number confirmation without a PDF.
CREATE FUNCTION app.instrument_give(p_event uuid,p_paper uuid,p_number text,p_handwritten boolean,p_to text,p_receipt uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE i public.issued_instruments; l public.instrument_leaves; result uuid; payment uuid;
  h text:=md5(jsonb_build_array(p_paper,p_number,p_handwritten,p_to,p_receipt)::text);
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  IF p_handwritten IS NULL OR length(p_to)>200 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  result:=app._event_begin(p_event,'instrument_give',h);
  i:=app._cheque_lock_paper(p_paper);
  IF NOT p_handwritten OR i.supplier_id IS NOT NULL THEN PERFORM app._cheque_pin(); END IF;
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF i.state='given' THEN RAISE EXCEPTION 'already_decided'; END IF;
  PERFORM app._cheque_check_book(i);
  PERFORM app._cheque_photo(p_receipt);
  IF p_handwritten AND i.state='prepared' AND i.leaf_id IS NULL THEN
    SELECT * INTO l FROM public.instrument_leaves WHERE company_id=i.company_id AND book_id=i.book_id AND state='free'
      ORDER BY number COLLATE "C" LIMIT 1 FOR UPDATE;
  ELSE
    SELECT * INTO l FROM public.instrument_leaves WHERE (company_id,id)=(i.company_id,i.leaf_id);
  END IF;
  IF l.id IS NULL OR l.number IS DISTINCT FROM p_number THEN RAISE EXCEPTION 'instrument_unavailable'; END IF;
  IF p_handwritten THEN
    IF i.state<>'prepared' OR l.state NOT IN ('free','reserved') OR l.sent_to_printer
      OR i.words_text IS NOT NULL THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  ELSIF i.state<>'printed' OR l.state<>'printed' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF i.supplier_id IS NOT NULL THEN payment:=app._cheque_supplier_payment(i,l.number,app.today()); END IF;
  UPDATE public.instrument_leaves SET state='used',issued_instrument_id=i.id WHERE id=l.id;
  UPDATE public.issued_instruments SET state='given',handwritten=p_handwritten,leaf_id=l.id,payment_id=payment,
    given_by=app.current_user_id(),given_at=now(),given_to=nullif(btrim(p_to),''),receipt_file_id=p_receipt WHERE id=i.id;
  PERFORM app._cheque_refresh_book(i.company_id,i.book_id);
  RETURN app._event_end(p_event,'instrument_give',h,i.id);
END $$;

CREATE FUNCTION app.instrument_outcome(p_event uuid,p_paper uuid,p_outcome text,p_day date,p_reason text,p_notice date) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE i public.issued_instruments; prior uuid; current_status app.payment_status; status_day date; target app.payment_status;
  h text:=md5(jsonb_build_array(p_paper,p_outcome,p_day,p_reason,p_notice)::text);
  rejection text:=CASE WHEN p_outcome='rejected' THEN nullif(btrim(p_reason),'') END;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  prior:=app._event_begin(p_event,'instrument_outcome',h);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  i:=app._cheque_lock_paper(p_paper);
  IF i.state<>'given' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF p_day IS NULL OR p_day<((i.given_at AT TIME ZONE 'Africa/Casablanca')::date) OR p_day>app.today()
      OR p_notice>app.today() OR p_notice<p_day THEN RAISE EXCEPTION 'invalid_date'; END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('cashed','rejected','cancelled') OR length(p_reason)>500
      OR (p_outcome='rejected' AND nullif(btrim(p_reason),'') IS NULL)
      OR (p_outcome<>'rejected' AND p_notice IS NOT NULL) THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF i.payment_id IS NULL THEN
    IF i.outcome IS NOT NULL AND NOT (i.outcome='rejected' AND p_outcome=i.outcome AND p_day=i.outcome_on
        AND i.reject_reason=btrim(p_reason) AND i.notice_received_on IS NULL AND p_notice IS NOT NULL) THEN RAISE EXCEPTION 'already_decided'; END IF;
    UPDATE public.issued_instruments SET outcome=p_outcome,outcome_on=p_day,reject_reason=rejection,
      notice_received_on=p_notice WHERE id=i.id;
  ELSE
    target:=CASE p_outcome WHEN 'cashed' THEN 'cleared' WHEN 'rejected' THEN 'bounced' ELSE 'cancelled' END;
    SELECT status,status_changed_on INTO STRICT current_status,status_day FROM public.payments WHERE (company_id,id)=(i.company_id,i.payment_id) FOR UPDATE;
    IF current_status<>target THEN
      PERFORM app._cheque_pin();
      PERFORM app.set_payment_status(i.payment_id,target,p_day);
    ELSIF p_outcome<>'rejected' OR p_day<>status_day OR (i.reject_reason IS NOT NULL AND
        (i.reject_reason IS DISTINCT FROM btrim(p_reason) OR i.notice_received_on IS NOT NULL OR p_notice IS NULL)) THEN RAISE EXCEPTION 'already_decided'; END IF;
    UPDATE public.issued_instruments SET reject_reason=rejection,notice_received_on=p_notice WHERE id=i.id;
  END IF;
  RETURN app._event_end(p_event,'instrument_outcome',h,i.id);
END $$;

CREATE FUNCTION app.instrument_live_lock_batch(p_ids uuid[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); books uuid[]; n integer;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  PERFORM app._cheque_pin();
  IF cardinality(p_ids) NOT BETWEEN 1 AND 25 OR p_ids IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
  SELECT count(*),array_agg(DISTINCT book_id) INTO n,books FROM public.issued_instruments WHERE company_id=c AND id=ANY(p_ids);
  IF n<>cardinality(p_ids) THEN RAISE EXCEPTION 'not_found'; END IF;
  IF cardinality(books)<>1 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  PERFORM id FROM public.instrument_books WHERE (company_id,id)=(c,books[1]) FOR UPDATE;
  PERFORM id FROM public.issued_instruments WHERE company_id=c AND book_id=books[1] AND id=ANY(p_ids) ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>cardinality(p_ids) THEN RAISE EXCEPTION 'stale'; END IF;
  PERFORM d.id FROM public.supplier_invoices d WHERE d.company_id=c AND d.id IN (
    SELECT a.document_id FROM public.issued_instrument_allocations a WHERE a.company_id=c AND a.issued_instrument_id=ANY(p_ids) AND NOT a.released
  ) ORDER BY d.id FOR UPDATE;
END $$;

CREATE FUNCTION app.instrument_supplier_reservations(p_supplier uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  RETURN (SELECT coalesce(jsonb_agg(DISTINCT a.document_id),'[]'::jsonb) FROM public.issued_instrument_allocations a
    JOIN public.issued_instruments i ON (i.company_id,i.id)=(a.company_id,a.issued_instrument_id)
    WHERE i.company_id=app.current_company_id() AND i.supplier_id=p_supplier AND i.state IN ('prepared','printed') AND NOT a.released);
END $$;

-- The same notification reaches the owner when an existing payment status op or a bank match records the bounce.
ALTER TABLE auth.account_notices ADD COLUMN instrument_id uuid,
  ADD FOREIGN KEY (company_id,instrument_id) REFERENCES public.issued_instruments(company_id,id);
ALTER TABLE auth.account_notices DROP CONSTRAINT account_notices_kind_check;
ALTER TABLE auth.account_notices ADD CONSTRAINT account_notices_kind_check
  CHECK (kind IN ('member_locked','owner_recovered','recovery_email_set','recovery_channel_set',
    'account_activated','new_browser','password_locked','password_changed','email_cleared','pin_setup_resumed','issued_paper_rejected'));
CREATE UNIQUE INDEX account_notices_rejected_paper ON auth.account_notices(company_id,user_id,instrument_id)
  WHERE kind='issued_paper_rejected';
-- A trusted bank worker keeps its row visibility when its recorded actor has since left.
-- App writes enter through the payment/issue definers, which already run as app_owner.
CREATE FUNCTION app._cheque_rejection_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE i public.issued_instruments; actor uuid;
BEGIN
  IF TG_TABLE_NAME='payments' THEN
    SELECT * INTO i FROM public.issued_instruments WHERE (company_id,payment_id)=(NEW.company_id,NEW.id);
    IF NOT FOUND THEN RETURN NEW; END IF;
  ELSE i:=NEW; END IF;
  SELECT m.user_id INTO actor FROM public.memberships m JOIN public.users u ON u.id=m.user_id
    WHERE (m.company_id,m.user_id)=(i.company_id,app.current_user_id()) AND m.active AND u.active;
  INSERT INTO auth.account_notices(company_id,user_id,kind,subject_user_id,instrument_id)
    SELECT m.company_id,m.user_id,'issued_paper_rejected',coalesce(actor,i.given_by),i.id
    FROM public.memberships m JOIN public.company_roles r ON (r.company_id,r.id)=(m.company_id,m.role_id)
    JOIN public.users u ON u.id=m.user_id
    WHERE m.company_id=i.company_id AND m.active AND r.active AND r.is_owner AND u.active AND NOT u.is_shop_account
    ON CONFLICT (company_id,user_id,instrument_id) WHERE kind='issued_paper_rejected' DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER issued_payment_bounced AFTER UPDATE OF status ON public.payments FOR EACH ROW
  WHEN (NEW.status='bounced' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION app._cheque_rejection_notice();
CREATE TRIGGER issued_paper_rejected AFTER UPDATE OF outcome ON public.issued_instruments FOR EACH ROW
  WHEN (NEW.outcome='rejected' AND OLD.outcome IS DISTINCT FROM NEW.outcome) EXECUTE FUNCTION app._cheque_rejection_notice();

DO $$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app._cheque_refresh_book(uuid,uuid)'::regprocedure,'app._instrument_leaf_transition()'::regprocedure,
    'app._instrument_live_job(uuid,uuid)'::regprocedure,'app._print_job_immutable()'::regprocedure,
    'app._issued_state_transition()'::regprocedure,'app._cheque_pin()'::regprocedure,'app._cheque_photo(uuid)'::regprocedure,
    'app._issued_summary(public.issued_instruments,text)'::regprocedure,'app._cheque_rejection_notice()'::regprocedure,
    'app._cheque_lock_paper(uuid)'::regprocedure,'app._cheque_check_book(public.issued_instruments)'::regprocedure,
    'app._cheque_supplier_payment(public.issued_instruments,text,date)'::regprocedure,
    'app._cheque_retire(public.issued_instruments,text,text,uuid)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner',sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,app_user',sig);
  END LOOP;
  FOREACH sig IN ARRAY ARRAY[
    'app.issued_cancel(uuid,text)'::regprocedure,'app.issued_get(uuid)'::regprocedure,'app.instrument_supplier_reservations(uuid)'::regprocedure,
    'app.instrument_live_begin(uuid,uuid,text,uuid,text)'::regprocedure,'app.instrument_live_lock_batch(uuid[])'::regprocedure,
    'app.instrument_print_answer(uuid,text,text,uuid,text)'::regprocedure,'app.instrument_print_history(uuid)'::regprocedure,
    'app.instrument_give(uuid,uuid,text,boolean,text,uuid)'::regprocedure,'app.instrument_outcome(uuid,uuid,text,date,text,date)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner',sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user',sig);
  END LOOP;
END $$;

-- 1484 (MONEY - cheque/LCN issue fields + print options; number reserved for this change)
--
-- GCE parity (gap list rows 13, 14, 16, 18): the issue form carries cause, remarks, invoice date, payment delay and due
-- date; an LCN is issued from the same dialog (drawer, drawee, due date); a cheque can be a « Duplicata de » a spoiled,
-- lost or cancelled leaf; and the user ticks print options (« barré », « payable à vue »; for an LCN the acceptance date
-- and « bon pour aval »). All off by default.
--
-- Storage: new columns on public.issued_instruments only. The table keeps its forced RLS, its audit_row trigger and its
-- entry in AUDITED_TABLES (db/test/audit.test.ts); no new table, so no new meta-test list entry is needed.
-- Restated functions (APPLIED LAST rule):
--    - app.issued_save              <- 1186_cheque_non_supplier_categories.sql:163
--    - app._issued_state_transition <- 1189_cheque_extras_with_bank_link.sql:47
--    - app.issued_get               <- 1189_cheque_extras_with_bank_link.sql:1512
--    - app._instrument_live_job     <- 0993_live_instrument_print.sql:236
-- New function: app.issued_duplicate_candidates (read helper for the « Duplicata de » picker).

ALTER TABLE public.issued_instruments
  ADD COLUMN remarks text CHECK (char_length(remarks) <= 500),
  ADD COLUMN invoice_date date,
  ADD COLUMN payment_delay_days integer CHECK (payment_delay_days BETWEEN 0 AND 3650),
  ADD COLUMN duplicate_of_leaf_id uuid,
  ADD COLUMN print_crossed boolean NOT NULL DEFAULT false,
  ADD COLUMN print_payable_at_sight boolean NOT NULL DEFAULT false,
  ADD COLUMN print_acceptance_date date,
  ADD COLUMN print_bon_pour_aval boolean NOT NULL DEFAULT false,
  ADD COLUMN drawee_name text CHECK (char_length(drawee_name) <= 200),
  ADD COLUMN drawee_address text CHECK (char_length(drawee_address) <= 500),
  ADD COLUMN drawee_branch text CHECK (char_length(drawee_branch) <= 200),
  ADD CONSTRAINT issued_duplicate_leaf_fk FOREIGN KEY (company_id, duplicate_of_leaf_id) REFERENCES public.instrument_leaves(company_id, id),
  ADD CONSTRAINT issued_print_options_by_kind CHECK (
    (kind = 'cheque' OR NOT (print_crossed OR print_payable_at_sight))
    AND (kind = 'lcn' OR (print_acceptance_date IS NULL AND NOT print_bon_pour_aval
                          AND drawee_name IS NULL AND drawee_address IS NULL AND drawee_branch IS NULL)));
-- One live paper per replaced leaf. A cancelled replacement frees the leaf for the next one.
CREATE UNIQUE INDEX issued_one_duplicate_per_leaf ON public.issued_instruments (company_id, duplicate_of_leaf_id)
  WHERE duplicate_of_leaf_id IS NOT NULL AND state <> 'cancelled';

-- Restated from 1186_cheque_non_supplier_categories.sql:163 (APPLIED LAST definition of app.issued_save).
CREATE OR REPLACE FUNCTION app.issued_save(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  ev uuid; h text; result uuid; paper uuid; previous_book uuid; new_book uuid; vendor uuid; expense uuid;
  b public.instrument_books; old_paper public.issued_instruments; leaf public.instrument_leaves;
  expense_row public.expenses;
  cat_row public.cheque_non_supplier_categories;
  cat_code text; acc_code text;
  lines jsonb; line jsonb; doc uuid; bill public.supplier_invoices; taken bigint; holder text;
  amount bigint; payee text; lang text; city text; issued date; due date; cause_text text; drawer text; address_text text;
  supplier_name text; supplier_address text;
  remarks_text text; inv_date date; delay int; dup_leaf uuid; dup public.instrument_leaves; dup_paper public.issued_instruments;
  crossed boolean; at_sight boolean; accept date; aval boolean; drawee text; drawee_addr text; drawee_br text;
  want_leaf boolean; retained_leaf uuid;
BEGIN
  PERFORM app._cheque_require('cheques.prepare');
  PERFORM app._json_keys(p,ARRAY['client_event_id','id','book_id','supplier_id','expense_id','non_supplier_category','payee_name','amount_centimes',
    'words_lang','place','issue_date','due_date','cause','drawer_name','drawer_address','reserve_leaf','allocations',
    'remarks','invoice_date','payment_delay_days','duplicate_of_leaf_id','print_crossed','print_payable_at_sight','print_acceptance_date',
    'print_bon_pour_aval','drawee_name','drawee_address','drawee_branch']);
  ev := app._j_uuid(p,'client_event_id'); h := md5((p-'client_event_id')::text);
  result := app._event_begin(ev,'issued_instrument_save',h);
  IF result IS NOT NULL THEN RETURN result; END IF;
  paper := app._j_uuid(p,'id'); new_book := app._j_uuid(p,'book_id');
  vendor := app._j_uuid(p,'supplier_id'); expense := app._j_uuid(p,'expense_id');
  cat_code := app._j_text(p,'non_supplier_category');
  payee := app._j_text(p,'payee_name'); city := app._j_text(p,'place');
  amount := app._j_bigint(p,'amount_centimes'); lang := coalesce(app._j_text(p,'words_lang'),'fr');
  issued := app._j_date(p,'issue_date'); due := app._j_date(p,'due_date');
  cause_text := app._j_text(p,'cause'); drawer := app._j_text(p,'drawer_name'); address_text := app._j_text(p,'drawer_address');
  want_leaf := coalesce(app._j_bool(p,'reserve_leaf'),true);
  remarks_text := app._j_text(p,'remarks'); inv_date := app._j_date(p,'invoice_date'); delay := app._j_int(p,'payment_delay_days');
  dup_leaf := app._j_uuid(p,'duplicate_of_leaf_id');
  crossed := coalesce(app._j_bool(p,'print_crossed'),false); at_sight := coalesce(app._j_bool(p,'print_payable_at_sight'),false);
  accept := app._j_date(p,'print_acceptance_date'); aval := coalesce(app._j_bool(p,'print_bon_pour_aval'),false);
  drawee := app._j_text(p,'drawee_name'); drawee_addr := app._j_text(p,'drawee_address'); drawee_br := app._j_text(p,'drawee_branch');
  IF char_length(remarks_text)>500 OR char_length(drawee)>200 OR char_length(drawee_addr)>500 OR char_length(drawee_br)>200
     OR (delay IS NOT NULL AND delay NOT BETWEEN 0 AND 3650) THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF due IS NOT NULL AND due<issued THEN RAISE EXCEPTION 'invalid_date'; END IF;
  IF amount IS NULL OR amount NOT BETWEEN 1 AND 1000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF issued IS NULL OR issued>app.today() THEN RAISE EXCEPTION 'invalid_date'; END IF;
  IF city IS NULL OR char_length(city)>120 OR lang NOT IN ('fr','ar') OR char_length(cause_text)>250
     OR num_nonnulls(vendor,expense)>1 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF cat_code IS NOT NULL THEN
    IF vendor IS NOT NULL OR expense IS NOT NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    SELECT * INTO cat_row FROM public.cheque_non_supplier_categories x WHERE x.code = cat_code;
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid_event'; END IF;
    IF cat_row.is_payroll AND NOT app._cheque_payroll_allowed(cat_code, true) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    acc_code := cat_row.account_code;
  END IF;
  lines := app._cheque_allocation_lines(coalesce(p->'allocations','[]'));
  IF jsonb_array_length(lines)>0 THEN
    IF vendor IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    IF (SELECT sum((x->>'net')::bigint) FROM jsonb_array_elements(lines) x) <> amount THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  END IF;

  -- Writers lock affected books by UUID, then the paper and its leaf. Supplier document locks
  -- are also taken in UUID order, including lines released by an edit, before reading balances.
  IF paper IS NOT NULL THEN
    SELECT i.book_id INTO previous_book FROM public.issued_instruments i WHERE i.company_id=c AND i.id=paper;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  END IF;
  PERFORM v.id FROM public.instrument_books v WHERE v.company_id=c AND v.id IN (previous_book,new_book) ORDER BY v.id FOR UPDATE;
  SELECT v.* INTO b FROM public.instrument_books v WHERE v.company_id=c AND v.id=new_book;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF b.status='closed' THEN RAISE EXCEPTION 'instrument_unavailable'; END IF;
  IF b.kind='lcn' AND (due IS NULL OR due<issued) THEN RAISE EXCEPTION 'invalid_date'; END IF;
  -- Print options and the drawee belong to one kind each. A cheque never prints an acceptance or an aval; an LCN is never crossed.
  IF b.kind='lcn' AND (crossed OR at_sight) THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF b.kind='cheque' AND (accept IS NOT NULL OR aval OR drawee IS NOT NULL OR drawee_addr IS NOT NULL OR drawee_br IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF accept IS NOT NULL AND (accept<issued OR accept>due) THEN RAISE EXCEPTION 'invalid_date'; END IF;
  -- « Duplicata de »: the replaced leaf is in this company, on the same account and kind, is spoiled, lost or cancelled,
  -- and is not already replaced by another live paper. The leaf row is locked so two writers cannot both claim it.
  IF dup_leaf IS NOT NULL THEN
    SELECT l.* INTO dup FROM public.instrument_leaves l WHERE l.company_id=c AND l.id=dup_leaf FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF dup.kind<>b.kind OR dup.bank_account_id<>b.bank_account_id OR (paper IS NOT NULL AND dup.issued_instrument_id = paper) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- The paper of the leaf: the one the leaf points to (a reprinted paper has moved to a new leaf but the old leaf keeps
    -- pointing to it), else the one sitting on it.
    SELECT i.* INTO dup_paper FROM public.issued_instruments i WHERE i.company_id=c
       AND (i.id=dup.issued_instrument_id OR i.leaf_id=dup.id) ORDER BY (i.id=dup.issued_instrument_id) DESC LIMIT 1;
    IF dup_paper.id IS NOT NULL AND NOT app._cheque_payroll_allowed(dup_paper.non_supplier_category,true) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
    -- A paper that is still alive (for example reprinted on a new leaf) is not replaced by a duplicate of its old leaf.
    IF dup_paper.id IS NOT NULL AND NOT (dup_paper.state='cancelled' OR coalesce(dup_paper.outcome='cancelled',false)
        OR EXISTS (SELECT 1 FROM public.payments pm WHERE (pm.company_id,pm.id)=(c,dup_paper.payment_id) AND pm.status='cancelled'))
      THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    -- Without a paper, only a spoiled or lost leaf qualifies (a free or reserved leaf does not).
    IF dup_paper.id IS NULL AND dup.state NOT IN ('spoiled','lost') THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    IF EXISTS (SELECT 1 FROM public.issued_instruments x WHERE x.company_id=c AND x.duplicate_of_leaf_id=dup.id
                  AND x.state<>'cancelled' AND x.id IS DISTINCT FROM paper) THEN RAISE EXCEPTION 'invalid_event'; END IF;
  END IF;
  IF paper IS NOT NULL THEN
    SELECT i.* INTO STRICT old_paper FROM public.issued_instruments i WHERE i.company_id=c AND i.id=paper FOR UPDATE;
    IF NOT app._cheque_payroll_allowed(old_paper.non_supplier_category, true) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
    IF old_paper.state<>'prepared' OR old_paper.book_id<>previous_book THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    IF old_paper.leaf_id IS NOT NULL THEN
      SELECT l.* INTO STRICT leaf FROM public.instrument_leaves l WHERE (l.company_id,l.id)=(c,old_paper.leaf_id) FOR UPDATE;
      IF leaf.state<>'reserved' OR leaf.sent_to_printer THEN RAISE EXCEPTION 'invalid_transition'; END IF;
      IF new_book=previous_book AND want_leaf THEN retained_leaf := leaf.id; END IF;
    END IF;
  END IF;
  IF vendor IS NOT NULL THEN
    SELECT s.name,s.address INTO supplier_name,supplier_address
      FROM public.suppliers s WHERE s.company_id=c AND s.id=vendor AND s.active;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    payee := coalesce(payee,supplier_name);
    IF b.kind='lcn' THEN
      drawer := coalesce(drawer,supplier_name);
      address_text := coalesce(address_text,supplier_address);
    END IF;
  END IF;
  IF payee IS NULL OR char_length(payee)>200 OR char_length(drawer)>200 OR char_length(address_text)>500 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF expense IS NOT NULL THEN
    PERFORM app.require_permission('expenses.view');
    -- Different books can cover the same expense. Serialize their claims before summing.
    SELECT e.* INTO expense_row FROM public.expenses e WHERE e.company_id=c AND e.id=expense FOR NO KEY UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF expense_row.status<>'confirmed' OR expense_row.paid_from IS DISTINCT FROM 'bank' THEN RAISE EXCEPTION 'invalid_event'; END IF;
    -- Expense papers have no supplier payment row. Given and cashed amounts still cover the expense.
    SELECT coalesce(sum(i.amount_centimes),0),
           (array_agg(concat_ws(' ',i.id::text,l.number) ORDER BY i.id))[1] INTO taken,holder
      FROM public.issued_instruments i
      LEFT JOIN public.instrument_leaves l ON (l.company_id,l.id)=(i.company_id,i.leaf_id)
     WHERE i.company_id=c AND i.expense_id=expense AND i.id IS DISTINCT FROM paper
       AND i.state<>'cancelled' AND (i.outcome IS NULL OR i.outcome='cashed');
    IF amount > expense_row.total_centimes-taken THEN
      IF holder IS NOT NULL THEN RAISE EXCEPTION 'over_allocated' USING DETAIL=holder; END IF;
      RAISE EXCEPTION 'over_allocated';
    END IF;
  END IF;
  PERFORM d.id FROM public.supplier_invoices d WHERE d.company_id=c AND d.id IN (
    SELECT (x->>'document_id')::uuid FROM jsonb_array_elements(lines) x
    UNION ALL SELECT a.document_id FROM public.issued_instrument_allocations a
      WHERE a.company_id=c AND a.issued_instrument_id=paper AND NOT a.released
  ) ORDER BY d.id FOR UPDATE;
  FOR line IN SELECT value FROM jsonb_array_elements(lines) LOOP
    doc := (line->>'document_id')::uuid;
    SELECT d.* INTO bill FROM public.supplier_invoices d WHERE d.company_id=c AND d.id=doc;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF bill.supplier_id<>vendor THEN RAISE EXCEPTION 'partner_mismatch'; END IF;
    IF bill.kind NOT IN ('invoice','opening') OR bill.status<>'confirmed' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    IF bill.kind='opening' AND line->'fiscal'<>'{}'::jsonb THEN RAISE EXCEPTION 'invalid_event'; END IF;
    SELECT coalesce(sum(r.gross_centimes),0)::bigint,
           (array_agg(concat_ws(' ',r.holder_id::text,r.leaf_number) ORDER BY r.holder_id))[1] INTO taken,holder
      FROM app._instrument_reservations(doc) r WHERE r.holder_id IS DISTINCT FROM paper;
    IF (line->>'gross')::bigint > app._document_open('out',doc)-taken THEN
      IF holder IS NOT NULL THEN RAISE EXCEPTION 'over_allocated' USING DETAIL=holder; END IF;
      RAISE EXCEPTION 'over_allocated';
    END IF;
  END LOOP;

  IF old_paper.leaf_id IS NOT NULL AND retained_leaf IS NULL THEN
    UPDATE public.instrument_leaves SET state='free',issued_instrument_id=NULL WHERE company_id=c AND id=old_paper.leaf_id;
  END IF;
  IF paper IS NULL THEN
    INSERT INTO public.issued_instruments(company_id,kind,book_id,bank_account_id,supplier_id,expense_id,
      non_supplier_category,account_code,payee_name,amount_centimes,
      words_lang,place,issue_date,due_date,cause,drawer_name,drawer_address,prepared_by,
      remarks,invoice_date,payment_delay_days,duplicate_of_leaf_id,print_crossed,print_payable_at_sight,print_acceptance_date,
      print_bon_pour_aval,drawee_name,drawee_address,drawee_branch)
      VALUES(c,b.kind,b.id,b.bank_account_id,vendor,expense,cat_code,acc_code,payee,amount,lang,city,issued,due,cause_text,drawer,address_text,app.current_user_id(),
        remarks_text,inv_date,delay,dup_leaf,crossed,at_sight,accept,aval,drawee,drawee_addr,drawee_br)
      RETURNING id INTO paper;
  ELSE
    UPDATE public.issued_instruments SET kind=b.kind,book_id=b.id,bank_account_id=b.bank_account_id,leaf_id=retained_leaf,
      supplier_id=vendor,expense_id=expense,non_supplier_category=cat_code,account_code=acc_code,
      payee_name=payee,amount_centimes=amount,words_lang=lang,place=city,issue_date=issued,
      due_date=due,cause=cause_text,drawer_name=drawer,drawer_address=address_text,
      remarks=remarks_text,invoice_date=inv_date,payment_delay_days=delay,duplicate_of_leaf_id=dup_leaf,
      print_crossed=crossed,print_payable_at_sight=at_sight,print_acceptance_date=accept,print_bon_pour_aval=aval,
      drawee_name=drawee,drawee_address=drawee_addr,drawee_branch=drawee_br WHERE company_id=c AND id=paper;
    UPDATE public.issued_instrument_allocations SET released=true WHERE company_id=c AND issued_instrument_id=paper AND NOT released;
  END IF;
  INSERT INTO public.issued_instrument_allocations(company_id,issued_instrument_id,document_id,amount_centimes,gross_centimes,fiscal)
    SELECT c,paper,(x->>'document_id')::uuid,(x->>'net')::bigint,(x->>'gross')::bigint,x->'fiscal' FROM jsonb_array_elements(lines) x;
  IF want_leaf AND retained_leaf IS NULL THEN
    SELECT l.* INTO leaf FROM public.instrument_leaves l WHERE l.company_id=c AND l.book_id=b.id AND l.state='free'
     ORDER BY l.number COLLATE "C" LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'instrument_unavailable'; END IF;
    UPDATE public.instrument_leaves SET state='reserved',issued_instrument_id=paper WHERE company_id=c AND id=leaf.id;
    UPDATE public.issued_instruments SET leaf_id=leaf.id WHERE company_id=c AND id=paper;
  END IF;
  PERFORM app._cheque_refresh_book(c,b.id);
  IF previous_book IS NOT NULL AND previous_book<>b.id THEN PERFORM app._cheque_refresh_book(c,previous_book); END IF;
  RETURN app._event_end(ev,'issued_instrument_save',h,paper);
END $$;

-- Restated from 1189_cheque_extras_with_bank_link.sql:47 (APPLIED LAST definition of app._issued_state_transition).
CREATE OR REPLACE FUNCTION app._issued_state_transition() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state = 'prepared' AND NEW.state IN ('printed', 'cancelled'))
    OR (OLD.state = 'prepared' AND NEW.state = 'given' AND NEW.handwritten)
    OR (OLD.state = 'printed' AND NEW.state IN ('given', 'cancelled'))
    OR (OLD.state = 'printed' AND NEW.state = 'prepared' AND NEW.leaf_id IS DISTINCT FROM OLD.leaf_id
        AND EXISTS (SELECT 1 FROM public.instrument_leaves WHERE (company_id, id) = (OLD.company_id, OLD.leaf_id) AND state IN ('lost', 'spoiled'))))
    THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF OLD.state IN ('given', 'cancelled')
     AND (to_jsonb(NEW) - ARRAY['outcome', 'outcome_on', 'reject_reason', 'reject_reason_code', 'notice_received_on', 'clearing_ledger_entry_id'])
         IS DISTINCT FROM
         (to_jsonb(OLD) - ARRAY['outcome', 'outcome_on', 'reject_reason', 'reject_reason_code', 'notice_received_on', 'clearing_ledger_entry_id']) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF OLD.words_text IS NOT NULL AND (NEW.book_id, NEW.kind, NEW.payee_name, NEW.amount_centimes, NEW.words_lang, NEW.words_text,
    NEW.place, NEW.issue_date, NEW.due_date, NEW.supplier_id, NEW.expense_id, NEW.non_supplier_category, NEW.account_code,
    NEW.cause, NEW.drawer_name, NEW.drawer_address,
    NEW.duplicate_of_leaf_id, NEW.print_crossed, NEW.print_payable_at_sight, NEW.print_acceptance_date, NEW.print_bon_pour_aval,
    NEW.drawee_name, NEW.drawee_address, NEW.drawee_branch)
    IS DISTINCT FROM (OLD.book_id, OLD.kind, OLD.payee_name, OLD.amount_centimes, OLD.words_lang, OLD.words_text, OLD.place, OLD.issue_date,
    OLD.due_date, OLD.supplier_id, OLD.expense_id, OLD.non_supplier_category, OLD.account_code, OLD.cause, OLD.drawer_name, OLD.drawer_address,
    OLD.duplicate_of_leaf_id, OLD.print_crossed, OLD.print_payable_at_sight, OLD.print_acceptance_date, OLD.print_bon_pour_aval,
    OLD.drawee_name, OLD.drawee_address, OLD.drawee_branch) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;

-- Restated from 1189_cheque_extras_with_bank_link.sql:1512 (APPLIED LAST definition of app.issued_get).
CREATE OR REPLACE FUNCTION app.issued_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE i public.issued_instruments; leaf_number text; allocations jsonb; bank_link jsonb; pay_reason text; dup_number text;
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  SELECT d.* INTO i FROM public.issued_instruments d WHERE d.company_id = app.current_company_id() AND d.id = p_id;
  IF NOT FOUND OR NOT app._cheque_payroll_allowed(i.non_supplier_category, false) THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT l.number INTO leaf_number FROM public.instrument_leaves l WHERE (l.company_id, l.id) = (i.company_id, i.leaf_id);
  IF i.duplicate_of_leaf_id IS NOT NULL THEN
    SELECT l.number INTO dup_number FROM public.instrument_leaves l WHERE (l.company_id, l.id) = (i.company_id, i.duplicate_of_leaf_id);
  END IF;
  IF i.payment_id IS NOT NULL THEN
    SELECT p.reject_reason INTO pay_reason FROM public.payments p WHERE (p.company_id, p.id) = (i.company_id, i.payment_id);
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'documentId', a.document_id, 'amountCentimes', a.amount_centimes, 'grossCentimes', a.gross_centimes,
      'fiscal', jsonb_strip_nulls(jsonb_build_object('grossCentimes', a.fiscal -> 'gross_centimes',
        'certificateRef', a.fiscal -> 'certificate_ref', 'cashException', a.fiscal -> 'cash_exception',
        'exceptionReference', a.fiscal -> 'exception_reference', 'betweenTraders', a.fiscal -> 'between_traders')))
      ORDER BY a.document_id), '[]') INTO allocations
    FROM public.issued_instrument_allocations a WHERE a.company_id = i.company_id AND a.issued_instrument_id = i.id AND NOT a.released;
  SELECT jsonb_build_object(
           'linkId', bl.id,
           'lineId', bl.line_id,
           'statementId', sl.statement_id,
           'bankAccountId', bl.bank_account_id,
           'effectiveDebitDate', bl.effective_debit_date,
           'bankMatchId', bl.bank_match_id,
           'ledgerEntryId', bl.ledger_entry_id,
           'clearedOnLink', bl.cleared_on_link
         )
    INTO bank_link
    FROM public.issued_instrument_bank_links bl
    JOIN public.bank_statement_lines sl ON (sl.company_id, sl.id) = (bl.company_id, bl.line_id)
   WHERE bl.company_id = i.company_id AND bl.issued_instrument_id = i.id AND bl.unlinked_at IS NULL;
  RETURN app._issued_summary(i, leaf_number) || jsonb_build_object(
    'cause', i.cause, 'drawerName', i.drawer_name,
    'drawerAddress', i.drawer_address, 'wordsText', i.words_text, 'paymentId', i.payment_id,
    'ledgerEntryId', i.ledger_entry_id, 'allocations', allocations,
    'preparedBy', i.prepared_by, 'preparedAt', i.prepared_at, 'cancelledBy', i.cancelled_by,
    'cancelledAt', i.cancelled_at, 'cancelReason', i.cancel_reason, 'givenTo', i.given_to,
    'rejectReason', coalesce(i.reject_reason, pay_reason), 'noticeReceivedOn', i.notice_received_on, 'bankLink', bank_link,
    'remarks', i.remarks, 'invoiceDate', i.invoice_date, 'paymentDelayDays', i.payment_delay_days,
    'duplicateOfLeafId', i.duplicate_of_leaf_id, 'duplicateOfLeafNumber', dup_number,
    'drawee', jsonb_build_object('name', i.drawee_name, 'address', i.drawee_address, 'branch', i.drawee_branch),
    'printOptions', jsonb_build_object('crossed', i.print_crossed, 'payableAtSight', i.print_payable_at_sight,
      'acceptanceDate', i.print_acceptance_date, 'bonPourAval', i.print_bon_pour_aval)
  );
END $$;

-- Restated from 0993_live_instrument_print.sql:236 (APPLIED LAST definition of app._instrument_live_job).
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
  -- Ticked print options and the drawee reach the paper snapshot only when set, so a paper without them prints as before.
  IF i.drawee_name IS NOT NULL OR i.drawee_address IS NOT NULL OR i.drawee_branch IS NOT NULL THEN
    paper:=paper||jsonb_strip_nulls(jsonb_build_object('draweeName',i.drawee_name,'draweeAddress',i.drawee_address,'draweeBranch',i.drawee_branch));
  END IF;
  IF i.print_crossed OR i.print_payable_at_sight OR i.print_acceptance_date IS NOT NULL OR i.print_bon_pour_aval THEN
    paper:=paper||jsonb_build_object('options',jsonb_build_object('crossed',i.print_crossed,'payableAtSight',i.print_payable_at_sight,
      'acceptanceDate',i.print_acceptance_date,'bonPourAval',i.print_bon_pour_aval));
  END IF;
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

-- Leaves a new paper on this book's account can replace: spoiled or lost leaves, and leaves whose paper was cancelled,
-- that no live paper replaces yet. Payroll-category papers are hidden from those who may not see payroll cheques.
CREATE FUNCTION app.issued_duplicate_candidates(p_book uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE c uuid := app.current_company_id(); b public.instrument_books;
BEGIN
  PERFORM app._cheque_require('cheques.prepare');
  SELECT v.* INTO b FROM public.instrument_books v WHERE v.company_id = c AND v.id = p_book;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('leafId', l.id, 'bookId', l.book_id, 'number', l.number,
            'state', CASE WHEN l.state IN ('spoiled', 'lost') THEN l.state ELSE 'cancelled' END,
            'payeeName', i.payee_name, 'amountCentimes', i.amount_centimes) ORDER BY l.number COLLATE "C", l.id), '[]')
    FROM public.instrument_leaves l
    LEFT JOIN public.issued_instruments i ON (i.company_id, i.id) = (l.company_id, l.issued_instrument_id)
    LEFT JOIN public.payments pm ON (pm.company_id, pm.id) = (i.company_id, i.payment_id)
   WHERE l.company_id = c AND l.bank_account_id = b.bank_account_id AND l.kind = b.kind
     AND ((i.id IS NULL AND l.state IN ('spoiled', 'lost'))
          OR (i.id IS NOT NULL AND (i.state = 'cancelled' OR i.outcome = 'cancelled' OR pm.status = 'cancelled')))
     AND app._cheque_payroll_allowed(i.non_supplier_category, true)
     AND NOT EXISTS (SELECT 1 FROM public.issued_instruments x
                      WHERE x.company_id = c AND x.duplicate_of_leaf_id = l.id AND x.state <> 'cancelled'));
END $$;

DO $$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY['app.issued_duplicate_candidates(uuid)'::regprocedure] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', sig);
  END LOOP;
END $$;

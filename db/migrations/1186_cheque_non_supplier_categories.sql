-- 1186 (W4-7b, MONEY + SECURITY - Fable review): guided CGNC categories for cheques to non-suppliers
-- with database-enforced RH/payroll AI wall.
--
-- 1. Reference table `public.cheque_non_supplier_categories`:
--    Guided non-supplier categories mapped to CGNC accounts (salaires 4432, CNSS 4441, IR 44525,
--    CIMR 4443, avance personnel 3431, TVA 4456, IS 4453, autres impôts 4452, compte courant associé 4463,
--    loyer 6131, assurances 6134, autre tiers 4488). Global read-only reference data (RLS enabled,
--    owned by app_owner, immutable trigger, read via app.cheque_non_supplier_categories_list).
-- 2. Columns added to `public.issued_instruments`:
--    - non_supplier_category (FK to cheque_non_supplier_categories; only when supplier_id & expense_id are NULL)
--    - account_code (resolved CGNC account code)
--    - ledger_entry_id (set at handover when ledger is live; immutable once given)
-- 3. DB-enforced RH/payroll AI wall:
--    - Payroll categories (4432 / 4441 / 44525 / 4443 / 3431) are ALWAYS blocked on app._payroll_ai_channel()
--      and require owner or payroll.pay (write) / payroll.view (read).
--    - When ledger is live, payroll-category cheques post through public.ledger_payroll_settlement_events +
--      app._ledger_from_pay_run with source_type = 'pay_run' (hidden by 0971/1035 app._ledger_ai_hidden_entries
--      and 1035 app._ledger_checks_treasury bank_vs_typed suppression without mutating posted entries).
--    - On rejected/cancelled outcome, any posted ledger_entry_id is REVERSED via app._ledger_reverse_entry
--      (with source_type = 'pay_run' for payroll categories, preserving the AI wall).
-- 4. Restated functions (APPLIED LAST rule):
--    - app.issued_save             <- 0991_issued_instruments.sql:368
--    - app.issued_list             <- 0991_issued_instruments.sql:511
--    - app.issued_cancel           <- 0993_live_instrument_print.sql:284
--    - app._issued_summary         <- 0993_live_instrument_print.sql:318
--    - app.issued_get              <- 0993_live_instrument_print.sql:329
--    - app._issued_state_transition<- 0993_live_instrument_print.sql:351
--    - app.instrument_give         <- 0993_live_instrument_print.sql:373
--    - app.instrument_outcome      <- 0993_live_instrument_print.sql:406 (+ p_reason_code DEFAULT NULL)

CREATE TABLE public.cheque_non_supplier_categories (
  code             text PRIMARY KEY CHECK (code ~ '^[a-z0-9_]{2,60}$'),
  account_code     text NOT NULL CHECK (account_code ~ '^[0-9]{4,10}$'),
  payroll_rule_key text CHECK (payroll_rule_key IS NULL OR payroll_rule_key ~ '^payroll_[a-z_]{2,40}$'),
  is_payroll       boolean NOT NULL DEFAULT false,
  label_fr         text NOT NULL CHECK (char_length(label_fr) BETWEEN 1 AND 200),
  label_ar         text NOT NULL CHECK (char_length(label_ar) BETWEEN 1 AND 200),
  sort_order       integer NOT NULL,
  CHECK (is_payroll = (payroll_rule_key IS NOT NULL))
);

ALTER TABLE public.cheque_non_supplier_categories OWNER TO app_owner;
ALTER TABLE public.cheque_non_supplier_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cheque_non_supplier_categories FROM PUBLIC, app_user;

INSERT INTO public.cheque_non_supplier_categories (code, account_code, payroll_rule_key, is_payroll, label_fr, label_ar, sort_order) VALUES
  ('salaires',         '4432',  'payroll_net',        true,  'Salaires nets',                   'الأجور الصافية',                           10),
  ('cnss',             '4441',  'payroll_cnss',       true,  'CNSS / AMO',                      'الصندوق الوطني للضمان الاجتماعي',          20),
  ('ir',               '44525', 'payroll_ir',         true,  'IR sur salaires',                 'الضريبة على الدخل (الأجور)',               30),
  ('cimr',             '4443',  'payroll_retirement', true,  'CIMR / Retraite',                 'صندوق التقاعد CIMR',                       40),
  ('avance_personnel', '3431',  'payroll_advances',   true,  'Avance au personnel',             'تسبيق للمستخدمين',                         50),
  ('tva',              '4456',  NULL,                 false, 'TVA due (DGI)',                   'الضريبة على القيمة المضافة المستحقة',      60),
  ('impot_societes',   '4453',  NULL,                 false, 'Impôt sur les sociétés (IS)',     'الضريبة على الشركات (IS)',                 70),
  ('impots_taxes',     '4452',  NULL,                 false, 'Autres impôts et taxes',          'ضرائب ورسوم أخرى',                         80),
  ('compte_associe',   '4463',  NULL,                 false, 'Compte courant associé / Gérant', 'الحساب الجاري للشركاء / المسيّر',          90),
  ('loyer',            '6131',  NULL,                 false, 'Loyer et charges locatives',      'الكراء والتكاليف الكرائية',               100),
  ('assurances',       '6134',  NULL,                 false, 'Primes d''assurances',            'أقساط التأمين',                           110),
  ('autre_tiers',      '4488',  NULL,                 false, 'Autre bénéficiaire hors fournisseur', 'مستفيد آخر غير مورّد',                120);

CREATE TRIGGER cheque_non_supplier_categories_immutable
  BEFORE UPDATE OR DELETE ON public.cheque_non_supplier_categories
  FOR EACH ROW EXECUTE FUNCTION app.tg_rule_defaults_immutable();

ALTER TABLE public.issued_instruments
  ADD COLUMN non_supplier_category text REFERENCES public.cheque_non_supplier_categories (code),
  ADD COLUMN account_code text CHECK (account_code IS NULL OR account_code ~ '^[0-9]{4,10}$'),
  ADD COLUMN ledger_entry_id uuid,
  ADD FOREIGN KEY (company_id, ledger_entry_id) REFERENCES public.ledger_entries (company_id, id),
  ADD CHECK (non_supplier_category IS NULL OR (supplier_id IS NULL AND expense_id IS NULL)),
  ADD CHECK ((non_supplier_category IS NULL) = (account_code IS NULL));

-- Widen ledger_payroll_settlement_events.source_event (1000:14) so rejected/cancelled payroll cheques
-- record their offsetting settlement event matching _ledger_reverse_entry's ledger_source_events key.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.ledger_payroll_settlement_events'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%source_event%'
  LOOP
    EXECUTE format('ALTER TABLE public.ledger_payroll_settlement_events DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.ledger_payroll_settlement_events
  ADD CONSTRAINT ledger_payroll_settlement_events_source_event_check
    CHECK (source_event IN ('pay', 'advance', 'cheque_rejected', 'cheque_cancelled'));

CREATE FUNCTION app._cheque_payroll_allowed(p_category text, p_write boolean) RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    v_is_payroll boolean;
  BEGIN
    IF p_category IS NULL THEN
      RETURN true;
    END IF;
    SELECT c.is_payroll INTO v_is_payroll
      FROM public.cheque_non_supplier_categories c
     WHERE c.code = p_category;
    IF NOT FOUND OR NOT v_is_payroll THEN
      RETURN true;
    END IF;
    IF app._payroll_ai_channel() THEN
      RETURN false;
    END IF;
    IF p_write THEN
      RETURN app.is_owner() OR app.has_permission('payroll.pay');
    END IF;
    RETURN app.is_owner() OR app.has_permission('payroll.view') OR app.has_permission('payroll.pay');
  END
  $$;

CREATE FUNCTION app.cheque_non_supplier_categories_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._cheque_require('supplier_payments.view');
    RETURN (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'code', c.code,
        'accountCode', c.account_code,
        'isPayroll', c.is_payroll,
        'labelFr', c.label_fr,
        'labelAr', c.label_ar
      ) ORDER BY c.sort_order, c.code), '[]'::jsonb)
      FROM public.cheque_non_supplier_categories c
      WHERE NOT c.is_payroll OR app.is_owner() OR app.has_permission('payroll.pay')
    );
  END
  $$;

-- Restated from 0993_live_instrument_print.sql:351 (APPLIED LAST definition of app._issued_state_transition).
-- Allows reject_reason_code on given/cancelled outcome updates and freezes non_supplier_category / account_code
-- once words_text is frozen.
CREATE OR REPLACE FUNCTION app._issued_state_transition() RETURNS trigger
  LANGUAGE plpgsql SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state='prepared' AND NEW.state IN ('printed','cancelled'))
    OR (OLD.state='prepared' AND NEW.state='given' AND NEW.handwritten)
    OR (OLD.state='printed' AND NEW.state IN ('given','cancelled'))
    OR (OLD.state='printed' AND NEW.state='prepared' AND NEW.leaf_id IS DISTINCT FROM OLD.leaf_id
        AND EXISTS (SELECT 1 FROM public.instrument_leaves WHERE (company_id,id)=(OLD.company_id,OLD.leaf_id) AND state IN ('lost','spoiled'))))
    THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF OLD.state IN ('given','cancelled') AND (to_jsonb(NEW)-ARRAY['outcome','outcome_on','reject_reason','reject_reason_code','notice_received_on'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['outcome','outcome_on','reject_reason','reject_reason_code','notice_received_on']) THEN RAISE EXCEPTION 'immutable_row'; END IF;
  IF OLD.words_text IS NOT NULL AND (NEW.book_id,NEW.kind,NEW.payee_name,NEW.amount_centimes,NEW.words_lang,NEW.words_text,
    NEW.place,NEW.issue_date,NEW.due_date,NEW.supplier_id,NEW.expense_id,NEW.non_supplier_category,NEW.account_code,
    NEW.cause,NEW.drawer_name,NEW.drawer_address)
    IS DISTINCT FROM (OLD.book_id,OLD.kind,OLD.payee_name,OLD.amount_centimes,OLD.words_lang,OLD.words_text,OLD.place,OLD.issue_date,
    OLD.due_date,OLD.supplier_id,OLD.expense_id,OLD.non_supplier_category,OLD.account_code,OLD.cause,OLD.drawer_name,OLD.drawer_address) THEN RAISE EXCEPTION 'immutable_row'; END IF;
  RETURN NEW;
END $$;

-- Restated from 0991_issued_instruments.sql:368 (APPLIED LAST definition of app.issued_save).
-- Adds optional non_supplier_category mapped to CGNC account_code with DB payroll guard.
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
  want_leaf boolean; retained_leaf uuid;
BEGIN
  PERFORM app._cheque_require('cheques.prepare');
  PERFORM app._json_keys(p,ARRAY['client_event_id','id','book_id','supplier_id','expense_id','non_supplier_category','payee_name','amount_centimes',
    'words_lang','place','issue_date','due_date','cause','drawer_name','drawer_address','reserve_leaf','allocations']);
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
      words_lang,place,issue_date,due_date,cause,drawer_name,drawer_address,prepared_by)
      VALUES(c,b.kind,b.id,b.bank_account_id,vendor,expense,cat_code,acc_code,payee,amount,lang,city,issued,due,cause_text,drawer,address_text,app.current_user_id())
      RETURNING id INTO paper;
  ELSE
    UPDATE public.issued_instruments SET kind=b.kind,book_id=b.id,bank_account_id=b.bank_account_id,leaf_id=retained_leaf,
      supplier_id=vendor,expense_id=expense,non_supplier_category=cat_code,account_code=acc_code,
      payee_name=payee,amount_centimes=amount,words_lang=lang,place=city,issue_date=issued,
      due_date=due,cause=cause_text,drawer_name=drawer,drawer_address=address_text WHERE company_id=c AND id=paper;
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

-- Restated from 0993_live_instrument_print.sql:318 (APPLIED LAST definition of app._issued_summary).
CREATE OR REPLACE FUNCTION app._issued_summary(i public.issued_instruments, p_leaf_number text) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('id',i.id,'kind',i.kind,'bookId',i.book_id,'leafId',i.leaf_id,'leafNumber',p_leaf_number,
    'bankAccountId',i.bank_account_id,'supplierId',i.supplier_id,'expenseId',i.expense_id,
    'nonSupplierCategory',i.non_supplier_category,'accountCode',i.account_code,
    'payeeName',i.payee_name,
    'amountCentimes',i.amount_centimes,'wordsLang',i.words_lang,'place',i.place,'issueDate',i.issue_date,'dueDate',i.due_date,
    'state',i.state,'handwritten',i.handwritten,'outcome',coalesce(i.outcome,
      CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END),
    'outcomeOn',coalesce(i.outcome_on,CASE WHEN p.status IN ('cleared','bounced','cancelled') THEN p.status_changed_on END),
    'rejectReasonCode',coalesce(i.reject_reason_code,p.reject_reason_code))
    FROM (SELECT 1) anchor LEFT JOIN public.payments p ON (p.company_id,p.id)=(i.company_id,i.payment_id)
$$;

-- Restated from 0991_issued_instruments.sql:511 (APPLIED LAST definition of app.issued_list).
-- Enforces DB payroll visibility on payroll-category cheques.
CREATE OR REPLACE FUNCTION app.issued_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  RETURN (SELECT coalesce(jsonb_agg(app._issued_summary(i,l.number) ORDER BY i.prepared_at DESC,i.id),'[]')
            FROM public.issued_instruments i LEFT JOIN public.instrument_leaves l ON (l.company_id,l.id)=(i.company_id,i.leaf_id)
           WHERE i.company_id=app.current_company_id()
             AND app._cheque_payroll_allowed(i.non_supplier_category, false));
END $$;

-- Restated from 0993_live_instrument_print.sql:329 (APPLIED LAST definition of app.issued_get).
CREATE OR REPLACE FUNCTION app.issued_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE i public.issued_instruments; leaf_number text; allocations jsonb; pay_reason text;
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  SELECT d.* INTO i FROM public.issued_instruments d WHERE d.company_id=app.current_company_id() AND d.id=p_id;
  IF NOT FOUND OR NOT app._cheque_payroll_allowed(i.non_supplier_category, false) THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT l.number INTO leaf_number FROM public.instrument_leaves l WHERE (l.company_id,l.id)=(i.company_id,i.leaf_id);
  IF i.payment_id IS NOT NULL THEN
    SELECT p.reject_reason INTO pay_reason FROM public.payments p WHERE (p.company_id,p.id)=(i.company_id,i.payment_id);
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'documentId',a.document_id,'amountCentimes',a.amount_centimes,'grossCentimes',a.gross_centimes,
      'fiscal',jsonb_strip_nulls(jsonb_build_object('grossCentimes',a.fiscal->'gross_centimes',
        'certificateRef',a.fiscal->'certificate_ref','cashException',a.fiscal->'cash_exception',
        'exceptionReference',a.fiscal->'exception_reference','betweenTraders',a.fiscal->'between_traders')))
      ORDER BY a.document_id),'[]') INTO allocations
    FROM public.issued_instrument_allocations a WHERE a.company_id=i.company_id AND a.issued_instrument_id=i.id AND NOT a.released;
  RETURN app._issued_summary(i,leaf_number) || jsonb_build_object('cause',i.cause,'drawerName',i.drawer_name,
    'drawerAddress',i.drawer_address,'wordsText',i.words_text,'paymentId',i.payment_id,'ledgerEntryId',i.ledger_entry_id,
    'allocations',allocations,
    'preparedBy',i.prepared_by,'preparedAt',i.prepared_at,'cancelledBy',i.cancelled_by,
    'cancelledAt',i.cancelled_at,'cancelReason',i.cancel_reason,'givenTo',i.given_to,
    'rejectReason',coalesce(i.reject_reason,pay_reason),'noticeReceivedOn',i.notice_received_on);
END $$;

-- Restated from 0993_live_instrument_print.sql:284 (APPLIED LAST definition of app.issued_cancel).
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
  IF NOT app._cheque_payroll_allowed(i.non_supplier_category, true) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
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

-- Restated from 0993_live_instrument_print.sql:373 (APPLIED LAST definition of app.instrument_give).
-- Posts balanced ledger entries for categorized non-supplier cheques when ledger is live, using
-- source_type = 'pay_run' via ledger_payroll_settlement_events for payroll categories (AI wall).
CREATE OR REPLACE FUNCTION app.instrument_give(p_event uuid,p_paper uuid,p_number text,p_handwritten boolean,p_to text,p_receipt uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE i public.issued_instruments; l public.instrument_leaves; result uuid; payment uuid;
  v_set public.ledger_settings; cat public.cheque_non_supplier_categories;
  v_entry uuid; v_src_ev text; v_pay_kind text; v_label text; v_lines jsonb;
  v_debit_acc uuid; v_bank_acc uuid; v_bank_journal text;
  h text:=md5(jsonb_build_array(p_paper,p_number,p_handwritten,p_to,p_receipt)::text);
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  IF p_handwritten IS NULL OR length(p_to)>200 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  result:=app._event_begin(p_event,'instrument_give',h);
  i:=app._cheque_lock_paper(p_paper);
  IF NOT app._cheque_payroll_allowed(i.non_supplier_category, true) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  IF NOT p_handwritten OR i.supplier_id IS NOT NULL OR i.non_supplier_category IS NOT NULL THEN PERFORM app._cheque_pin(); END IF;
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
  IF i.supplier_id IS NOT NULL THEN
    payment:=app._cheque_supplier_payment(i,l.number,app.today());
  ELSIF i.expense_id IS NULL AND i.non_supplier_category IS NOT NULL THEN
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id=i.company_id FOR SHARE;
    IF coalesce(v_set.live, false) THEN
      SELECT * INTO STRICT cat FROM public.cheque_non_supplier_categories x WHERE x.code=i.non_supplier_category;
      SELECT bt.account_id, bt.journal_code INTO v_bank_acc, v_bank_journal
        FROM app._ledger_bank_target(i.company_id, i.bank_account_id) bt;
      IF cat.is_payroll THEN
        -- Payroll categories post under source_type 'pay_run' via ledger_payroll_settlement_events so
        -- 0971/1035/1166 AI ledger wall and bank_vs_typed suppression hide them from every AI channel.
        -- Includes bank_account_id so 1165 _ledger_from_pay_run posts to the cheque book's 5141x/BQn.
        -- Label stays neutral (no person name in ledger lines).
        v_src_ev := CASE WHEN cat.code = 'avance_personnel' THEN 'advance' ELSE 'pay' END;
        v_pay_kind := CASE cat.code
          WHEN 'salaires' THEN 'wages'
          WHEN 'cnss' THEN 'cnss'
          WHEN 'ir' THEN 'ir'
          WHEN 'cimr' THEN 'cimr'
          WHEN 'avance_personnel' THEN 'advance'
        END;
        v_label := left('Paiement ' || cat.label_fr || ' — chèque n° ' || l.number, 200);
        v_lines := jsonb_build_array(
          jsonb_build_object('key', cat.payroll_rule_key, 'debit', i.amount_centimes, 'credit', 0),
          jsonb_build_object('key', 'bank', 'bank_account_id', i.bank_account_id, 'debit', 0, 'credit', i.amount_centimes)
        );
        INSERT INTO public.ledger_payroll_settlement_events (
          company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
        ) VALUES (
          i.company_id, i.id, v_src_ev, v_pay_kind, app.today(), v_bank_journal, v_label, v_lines, i.amount_centimes
        ) ON CONFLICT (company_id, source_id, source_event) DO NOTHING;
        v_entry := app._ledger_from_pay_run(i.id, v_src_ev);
      ELSE
        SELECT a.id INTO v_debit_acc FROM public.ledger_accounts a
         WHERE a.company_id=i.company_id AND a.code=cat.account_code AND a.active AND NOT a.is_group;
        IF v_debit_acc IS NULL THEN RAISE EXCEPTION 'rule_missing'; END IF;
        v_label := left(cat.label_fr || ' — ' || i.payee_name || ' (' || l.number || ')', 200);
        v_entry := app._ledger_post(i.company_id, v_bank_journal, app.today(), i.issue_date, 'auto',
          'issued_instrument', i.id, 'give', v_label,
          jsonb_build_array(
            jsonb_build_object('account_id', v_debit_acc, 'debit', i.amount_centimes, 'label', v_label),
            jsonb_build_object('account_id', v_bank_acc, 'credit', i.amount_centimes, 'label', v_label)
          ), 'refuse');
      END IF;
    END IF;
  END IF;
  UPDATE public.instrument_leaves SET state='used',issued_instrument_id=i.id WHERE id=l.id;
  UPDATE public.issued_instruments SET state='given',handwritten=p_handwritten,leaf_id=l.id,payment_id=payment,
    ledger_entry_id=v_entry,
    given_by=app.current_user_id(),given_at=now(),given_to=nullif(btrim(p_to),''),receipt_file_id=p_receipt WHERE id=i.id;
  PERFORM app._cheque_refresh_book(i.company_id,i.book_id);
  RETURN app._event_end(p_event,'instrument_give',h,i.id);
END $$;

-- Restated from 0993_live_instrument_print.sql:406 (APPLIED LAST definition of app.instrument_outcome).
-- Replaced 6-arg signature with defaulted 7-arg signature (+ p_reason_code text DEFAULT NULL).
-- Supports structured rejection reasons, enforces payroll guard, and reverses posted non-supplier ledger entries.
DROP FUNCTION app.instrument_outcome(uuid,uuid,text,date,text,date);
CREATE FUNCTION app.instrument_outcome(
  p_event uuid,
  p_paper uuid,
  p_outcome text,
  p_day date,
  p_reason text,
  p_notice date,
  p_reason_code text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE i public.issued_instruments; prior uuid; current_status app.payment_status; status_day date; target app.payment_status;
  cat public.cheque_non_supplier_categories;
  h text := CASE
    WHEN p_reason_code IS NULL THEN md5(jsonb_build_array(p_paper,p_outcome,p_day,p_reason,p_notice)::text)
    ELSE md5(jsonb_build_array(p_paper,p_outcome,p_day,p_reason,p_notice,p_reason_code)::text)
  END;
  rejection text;
  rev_source text;
  rev_label text;
  v_rev uuid;
  v_rev_day date;
  v_rev_journal text;
  v_pay_kind text;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  prior:=app._event_begin(p_event,'instrument_outcome',h);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  i:=app._cheque_lock_paper(p_paper);
  IF NOT app._cheque_payroll_allowed(i.non_supplier_category, true) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  IF i.state<>'given' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF p_day IS NULL OR p_day<((i.given_at AT TIME ZONE 'Africa/Casablanca')::date) OR p_day>app.today()
      OR p_notice>app.today() OR p_notice<p_day THEN RAISE EXCEPTION 'invalid_date'; END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('cashed','rejected','cancelled') OR length(p_reason)>500
      OR (p_outcome<>'rejected' AND (p_notice IS NOT NULL OR p_reason_code IS NOT NULL)) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF p_outcome='rejected' THEN
    rejection := app._resolve_rejection_reason(i.kind, p_reason_code, p_reason);
    IF rejection IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
  END IF;
  IF i.payment_id IS NULL THEN
    IF i.outcome IS NOT NULL AND NOT (i.outcome='rejected' AND p_outcome=i.outcome AND p_day=i.outcome_on
        AND i.reject_reason=rejection
        AND (p_reason_code IS NULL OR i.reject_reason_code IS NOT DISTINCT FROM p_reason_code)
        AND i.notice_received_on IS NULL AND p_notice IS NOT NULL) THEN RAISE EXCEPTION 'already_decided'; END IF;
    IF i.outcome IS NULL AND p_outcome IN ('rejected','cancelled') AND i.ledger_entry_id IS NOT NULL THEN
      PERFORM app._cheque_pin();
      SELECT * INTO STRICT cat FROM public.cheque_non_supplier_categories x WHERE x.code=i.non_supplier_category;
      rev_source := CASE WHEN cat.is_payroll THEN 'pay_run' ELSE 'issued_instrument' END;
      rev_label := left((CASE WHEN p_outcome='rejected' THEN 'Rejet ' ELSE 'Annulation ' END) || cat.label_fr, 200);
      v_rev := app._ledger_reverse_entry(i.company_id, i.ledger_entry_id, rev_source, i.id, 'cheque_' || p_outcome, rev_label, false);
      IF cat.is_payroll THEN
        -- Record the matching offsetting settlement event with the same (source_id, source_event) as the
        -- reversal's ledger_source_events row so 1241 app._ledger_checks_payroll and carry_in net to 0
        -- while app._ledger_pending_events sees it as already posted (never double-posted).
        SELECT e.entry_date, j.code INTO STRICT v_rev_day, v_rev_journal
          FROM public.ledger_entries e
          JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
         WHERE e.company_id = i.company_id AND e.id = v_rev;
        v_pay_kind := CASE cat.code
          WHEN 'salaires' THEN 'wages'
          WHEN 'cnss' THEN 'cnss'
          WHEN 'ir' THEN 'ir'
          WHEN 'cimr' THEN 'cimr'
          WHEN 'avance_personnel' THEN 'advance'
        END;
        INSERT INTO public.ledger_payroll_settlement_events (
          company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
        ) VALUES (
          i.company_id, i.id, 'cheque_' || p_outcome, v_pay_kind, v_rev_day, v_rev_journal, rev_label,
          jsonb_build_array(
            jsonb_build_object('key', cat.payroll_rule_key, 'debit', 0, 'credit', i.amount_centimes),
            jsonb_build_object('key', 'bank', 'bank_account_id', i.bank_account_id, 'debit', i.amount_centimes, 'credit', 0)
          ),
          i.amount_centimes
        ) ON CONFLICT (company_id, source_id, source_event) DO NOTHING;
      END IF;
    END IF;
    UPDATE public.issued_instruments SET outcome=p_outcome,outcome_on=p_day,reject_reason=rejection,
      reject_reason_code=CASE WHEN p_outcome='rejected' THEN coalesce(p_reason_code, i.reject_reason_code) END,
      notice_received_on=p_notice WHERE id=i.id;
  ELSE
    target:=CASE p_outcome WHEN 'cashed' THEN 'cleared' WHEN 'rejected' THEN 'bounced' ELSE 'cancelled' END;
    SELECT status,status_changed_on INTO STRICT current_status,status_day FROM public.payments WHERE (company_id,id)=(i.company_id,i.payment_id) FOR UPDATE;
    IF current_status<>target THEN
      PERFORM app._cheque_pin();
      PERFORM app.set_payment_status(i.payment_id,target,p_day,
        CASE WHEN target='bounced' THEN p_reason_code END,
        CASE WHEN target='bounced' THEN rejection END);
    ELSIF p_outcome<>'rejected' OR p_day<>status_day OR (i.reject_reason IS NOT NULL AND
        (i.reject_reason IS DISTINCT FROM rejection
         OR (p_reason_code IS NOT NULL AND i.reject_reason_code IS DISTINCT FROM p_reason_code)
         OR i.notice_received_on IS NOT NULL OR p_notice IS NULL)) THEN RAISE EXCEPTION 'already_decided'; END IF;
    UPDATE public.issued_instruments SET reject_reason=rejection,
      reject_reason_code=CASE WHEN p_outcome='rejected' THEN coalesce(p_reason_code, i.reject_reason_code) END,
      notice_received_on=p_notice WHERE id=i.id;
  END IF;
  RETURN app._event_end(p_event,'instrument_outcome',h,i.id);
END $$;

DO $$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app._cheque_payroll_allowed(text,boolean)'::regprocedure,
    'app._issued_state_transition()'::regprocedure,
    'app._issued_summary(public.issued_instruments,text)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user', sig);
  END LOOP;
  FOREACH sig IN ARRAY ARRAY[
    'app.cheque_non_supplier_categories_list()'::regprocedure,
    'app.issued_save(jsonb)'::regprocedure,
    'app.issued_list()'::regprocedure,
    'app.issued_get(uuid)'::regprocedure,
    'app.issued_cancel(uuid,text)'::regprocedure,
    'app.instrument_give(uuid,uuid,text,boolean,text,uuid)'::regprocedure,
    'app.instrument_outcome(uuid,uuid,text,date,text,date,text)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', sig);
  END LOOP;
END $$;

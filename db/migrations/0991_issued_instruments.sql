-- B2: cheque/LCN books, paper drafts and gross supplier-bill reservations.
-- No payment, journal entry or PDF is made by these operations. 0992 adds layouts;
-- the handover uses the supplier recorder and the transfer block extends document_reserved.
INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('cheques.prepare', ARRAY['supplier_payments.view'], false, false),
  ('cheques.issue', ARRAY['cheques.prepare','supplier_payments.record'], false, false);

INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT k, 'cheques.prepare' FROM unnest(ARRAY['admin','finance','achats']) k
UNION ALL
SELECT template_key, 'cheques.issue' FROM public.template_role_permissions
 WHERE permission_code = 'supplier_payments.record' AND template_key IN ('admin','finance','achats');

-- Existing named roles may have been customised. Only add a right when the role
-- already holds its underlying supplier rights. Custom and legacy office roles are untouched.
INSERT INTO public.role_permissions (company_id, role_id, permission_code)
SELECT r.company_id, r.id, t.permission_code
  FROM public.company_roles r
  JOIN public.template_role_permissions t ON t.template_key = r.template_key
 WHERE t.permission_code IN ('cheques.prepare','cheques.issue')
   AND EXISTS (SELECT 1 FROM public.role_permissions p WHERE p.role_id = r.id AND p.permission_code = 'supplier_payments.view')
   AND EXISTS (SELECT 1 FROM public.role_permissions p WHERE p.role_id = r.id AND p.permission_code = 'purchases.view')
   AND (t.permission_code = 'cheques.prepare'
        OR EXISTS (SELECT 1 FROM public.role_permissions p WHERE p.role_id = r.id AND p.permission_code = 'supplier_payments.record'))
ON CONFLICT DO NOTHING;

-- The 0950 transaction guard covers hosted model calls as well as connectors.
-- Check it and shared shop sessions even on reads: supplier_payments.view alone is connector-safe.
CREATE FUNCTION app._cheque_require(p_code text) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  PERFORM app.require_permission(p_code);
  IF app._payroll_ai_channel()
     OR EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = app.current_device_id() AND d.kind = 'shop')
     OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF p_code IN ('cheques.prepare','cheques.issue') THEN
    PERFORM app.require_permission('supplier_payments.view');
  END IF;
  IF p_code = 'cheques.issue' THEN
    PERFORM app.require_permission('cheques.prepare');
    PERFORM app.require_permission('supplier_payments.record');
  END IF;
END $$;

-- Same limited definer-lookup pattern as 0268/0565. Public bank management and
-- RIB/key functions retain their existing gates. Book selectors project only id and labels.
CREATE POLICY cheque_book_account_lookup ON public.bank_accounts FOR SELECT TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('cheques.issue')));

CREATE TABLE public.instrument_books (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  kind text NOT NULL CHECK (kind IN ('cheque','lcn')),
  bank_account_id uuid NOT NULL,
  series text NOT NULL DEFAULT '' CHECK (series = btrim(series) AND char_length(series) <= 40),
  first_number text NOT NULL CHECK (first_number COLLATE "C" ~ '^[0-9]+$'),
  last_number text NOT NULL CHECK (last_number COLLATE "C" ~ '^[0-9]+$'),
  received_on date NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','finished','closed')),
  note text CHECK (char_length(note) <= 500),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id,id),
  UNIQUE (company_id,id,bank_account_id,kind,series),
  UNIQUE (company_id,id,bank_account_id,kind),
  CHECK (char_length(first_number) = char_length(last_number) AND (kind <> 'cheque' OR char_length(first_number) = 7)),
  CHECK (last_number::numeric - first_number::numeric BETWEEN 0 AND 499),
  FOREIGN KEY (company_id,bank_account_id) REFERENCES public.bank_accounts(company_id,id),
  FOREIGN KEY (company_id,created_by) REFERENCES public.memberships(company_id,user_id)
);

CREATE TABLE public.instrument_leaves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  book_id uuid NOT NULL,
  bank_account_id uuid NOT NULL,
  kind text NOT NULL,
  series text NOT NULL,
  number text NOT NULL CHECK (number COLLATE "C" ~ '^[0-9]+$'),
  state text NOT NULL DEFAULT 'free' CHECK (state IN ('free','reserved','printing','printed','used','spoiled','lost')),
  sent_to_printer boolean NOT NULL DEFAULT false,
  issued_instrument_id uuid,
  spoiled_reason text CHECK (char_length(spoiled_reason) BETWEEN 1 AND 500),
  spoiled_by uuid,
  spoiled_at timestamptz,
  photo_file_id uuid,
  UNIQUE (company_id,id),
  UNIQUE (company_id,book_id,id),
  UNIQUE (company_id,book_id,number),
  CHECK (state <> 'free' OR issued_instrument_id IS NULL),
  CHECK (state NOT IN ('reserved','printing','printed','used') OR issued_instrument_id IS NOT NULL),
  CHECK (state NOT IN ('spoiled','lost') OR (spoiled_reason IS NOT NULL AND spoiled_by IS NOT NULL AND spoiled_at IS NOT NULL)),
  FOREIGN KEY (company_id,book_id,bank_account_id,kind,series)
    REFERENCES public.instrument_books(company_id,id,bank_account_id,kind,series),
  FOREIGN KEY (company_id,spoiled_by) REFERENCES public.memberships(company_id,user_id),
  FOREIGN KEY (company_id,photo_file_id) REFERENCES public.files(company_id,id)
);
-- Per leaf, including overlap across books with different zero-padding. Keep the
-- original text for printing; the unique index is the final arbiter between writers.
CREATE UNIQUE INDEX instrument_leaf_number_once ON public.instrument_leaves
  (company_id,bank_account_id,kind,series,(number::numeric));
CREATE INDEX instrument_free_leaves ON public.instrument_leaves (company_id,book_id,number COLLATE "C") WHERE state = 'free';

CREATE TABLE public.issued_instruments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  kind text NOT NULL,
  book_id uuid NOT NULL,
  leaf_id uuid,
  bank_account_id uuid NOT NULL,
  supplier_id uuid,
  expense_id uuid,
  payee_name text NOT NULL CHECK (btrim(payee_name) <> '' AND char_length(payee_name) <= 200),
  amount_centimes bigint NOT NULL CHECK (amount_centimes BETWEEN 1 AND 1000000000000),
  words_lang text NOT NULL CHECK (words_lang IN ('fr','ar')),
  words_text text,
  place text NOT NULL CHECK (btrim(place) <> '' AND char_length(place) <= 120),
  issue_date date NOT NULL,
  due_date date,
  cause text CHECK (char_length(cause) <= 250),
  drawer_name text CHECK (char_length(drawer_name) <= 200),
  drawer_address text CHECK (char_length(drawer_address) <= 500),
  handwritten boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared','printed','given','cancelled')),
  payment_id uuid,
  outcome text CHECK (outcome IN ('cashed','rejected','cancelled')),
  outcome_on date,
  reject_reason text,
  notice_received_on date,
  given_by uuid,
  given_at timestamptz,
  given_to text,
  receipt_file_id uuid,
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT now(),
  printed_by uuid,
  printed_at timestamptz,
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text,
  UNIQUE (company_id,id),
  UNIQUE (company_id,leaf_id),
  UNIQUE (company_id,payment_id),
  CHECK (num_nonnulls(supplier_id,expense_id) <= 1),
  CHECK (kind <> 'lcn' OR due_date >= issue_date AND due_date IS NOT NULL),
  CHECK (payment_id IS NULL OR (supplier_id IS NOT NULL AND outcome IS NULL)),
  CHECK (outcome IS NULL OR (state = 'given' AND payment_id IS NULL AND supplier_id IS NULL)),
  CHECK ((outcome IS NULL) = (outcome_on IS NULL)),
  FOREIGN KEY (company_id,book_id,bank_account_id,kind) REFERENCES public.instrument_books(company_id,id,bank_account_id,kind),
  FOREIGN KEY (company_id,book_id,leaf_id) REFERENCES public.instrument_leaves(company_id,book_id,id),
  FOREIGN KEY (company_id,supplier_id) REFERENCES public.suppliers(company_id,id),
  FOREIGN KEY (company_id,expense_id) REFERENCES public.expenses(company_id,id),
  FOREIGN KEY (company_id,payment_id) REFERENCES public.payments(company_id,id),
  FOREIGN KEY (company_id,receipt_file_id) REFERENCES public.files(company_id,id),
  FOREIGN KEY (company_id,prepared_by) REFERENCES public.memberships(company_id,user_id),
  FOREIGN KEY (company_id,printed_by) REFERENCES public.memberships(company_id,user_id),
  FOREIGN KEY (company_id,cancelled_by) REFERENCES public.memberships(company_id,user_id),
  FOREIGN KEY (company_id,given_by) REFERENCES public.memberships(company_id,user_id)
);
ALTER TABLE public.instrument_leaves ADD FOREIGN KEY (company_id,issued_instrument_id) REFERENCES public.issued_instruments(company_id,id);
CREATE INDEX issued_instruments_by_book ON public.issued_instruments(company_id,book_id,state);
CREATE INDEX issued_instruments_by_expense ON public.issued_instruments(company_id,expense_id) WHERE expense_id IS NOT NULL;

CREATE TABLE public.issued_instrument_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  issued_instrument_id uuid NOT NULL,
  document_id uuid NOT NULL,
  amount_centimes bigint NOT NULL CHECK (amount_centimes BETWEEN 1 AND 1000000000000),
  gross_centimes bigint NOT NULL CHECK (gross_centimes BETWEEN amount_centimes AND 1000000000000),
  fiscal jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(fiscal) = 'object'),
  -- Edits preserve the earlier bill lines for audit. A cancelled paper keeps its final lines.
  released boolean NOT NULL DEFAULT false,
  UNIQUE (company_id,id),
  FOREIGN KEY (company_id,issued_instrument_id) REFERENCES public.issued_instruments(company_id,id),
  FOREIGN KEY (company_id,document_id) REFERENCES public.supplier_invoices(company_id,id)
);
CREATE UNIQUE INDEX issued_allocation_live_line ON public.issued_instrument_allocations(company_id,issued_instrument_id,document_id) WHERE NOT released;
CREATE INDEX issued_allocation_document ON public.issued_instrument_allocations(company_id,document_id,issued_instrument_id) WHERE NOT released;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['instrument_books','instrument_leaves','issued_instruments','issued_instrument_allocations'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner',t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY company_wall ON public.%I FOR ALL TO app_owner
      USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()))',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user',t);
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.audit_row()',t);
    EXECUTE format('CREATE TRIGGER no_delete BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable()',t);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable()',t);
    INSERT INTO public.audit_read_rules (table_name,permission_code) VALUES (t,'supplier_payments.view');
  END LOOP;
END $$;

CREATE FUNCTION app.instrument_book_accounts() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'label',label,'bankName',bank_name) ORDER BY label,id),'[]')
            FROM public.bank_accounts WHERE company_id = app.current_company_id() AND active);
END $$;

CREATE FUNCTION app.instrument_book_create(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  ev uuid; account_id uuid; book uuid; h text; k text; s text; first_no text; last_no text;
  received date; note_text text;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  PERFORM app._json_keys(p,ARRAY['client_event_id','bank_account_id','kind','series','first_number','last_number','received_on','note']);
  ev := app._j_uuid(p,'client_event_id');
  h := md5((p - 'client_event_id')::text);
  book := app._event_begin(ev,'instrument_book_create',h);
  IF book IS NOT NULL THEN RETURN book; END IF;
  account_id := app._j_uuid(p,'bank_account_id');
  k := app._j_text(p,'kind');
  s := coalesce(app._j_text(p,'series'),'');
  first_no := p->>'first_number'; last_no := p->>'last_number';
  received := coalesce(app._j_date(p,'received_on'),app.today());
  note_text := app._j_text(p,'note');
  IF k IS NULL OR k NOT IN ('cheque','lcn') OR char_length(s)>40 OR char_length(note_text)>500
     OR jsonb_typeof(p->'first_number') IS DISTINCT FROM 'string' OR jsonb_typeof(p->'last_number') IS DISTINCT FROM 'string'
     OR first_no COLLATE "C" !~ '^[0-9]+$' OR last_no COLLATE "C" !~ '^[0-9]+$'
     OR char_length(first_no)<>char_length(last_no) OR (k='cheque' AND char_length(first_no)<>7) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF last_no::numeric - first_no::numeric NOT BETWEEN 0 AND 499 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bank_accounts a WHERE a.company_id=c AND a.id=account_id AND a.active) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  INSERT INTO public.instrument_books(company_id,kind,bank_account_id,series,first_number,last_number,received_on,note,created_by)
    VALUES(c,k,account_id,s,first_no,last_no,received,note_text,app.current_user_id()) RETURNING id INTO book;
  BEGIN
    INSERT INTO public.instrument_leaves(company_id,book_id,bank_account_id,kind,series,number)
      SELECT c,book,account_id,k,s,lpad(n::text,char_length(first_no),'0')
        FROM generate_series(first_no::numeric,last_no::numeric) n ORDER BY n;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'number_taken';
  END;
  RETURN app._event_end(ev,'instrument_book_create',h,book);
END $$;

CREATE FUNCTION app._cheque_book_json(b public.instrument_books) RETURNS jsonb
  LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('id',b.id,'kind',b.kind,'bankAccountId',b.bank_account_id,'series',b.series,'firstNumber',b.first_number,
    'lastNumber',b.last_number,'receivedOn',b.received_on,'status',b.status,'note',b.note)
$$;

CREATE FUNCTION app.instrument_books_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  RETURN (SELECT coalesce(jsonb_agg(app._cheque_book_json(b) ORDER BY b.received_on DESC,b.id),'[]')
            FROM public.instrument_books b WHERE b.company_id=app.current_company_id());
END $$;

CREATE FUNCTION app.instrument_book_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE b public.instrument_books;
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  SELECT * INTO b FROM public.instrument_books x WHERE x.company_id=app.current_company_id() AND x.id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  RETURN app._cheque_book_json(b) || jsonb_build_object('createdBy',b.created_by,'createdAt',b.created_at,
    'leaves', (SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',l.id,'number',l.number,'state',l.state,'issuedInstrumentId',l.issued_instrument_id,
    'spoiledReason',l.spoiled_reason,'spoiledBy',l.spoiled_by,'spoiledAt',l.spoiled_at,
    'photoFileId',l.photo_file_id) ORDER BY l.number COLLATE "C"),'[]')
    FROM public.instrument_leaves l WHERE l.company_id=b.company_id AND l.book_id=b.id));
END $$;

CREATE FUNCTION app._cheque_refresh_book(p_company uuid,p_book uuid) RETURNS void
  LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, public, pg_temp AS $$
  UPDATE public.instrument_books b SET status=CASE WHEN EXISTS
    (SELECT 1 FROM public.instrument_leaves l WHERE l.company_id=b.company_id AND l.book_id=b.id AND l.state='free')
    THEN 'active' ELSE 'finished' END WHERE b.company_id=p_company AND b.id=p_book AND b.status<>'closed'
$$;

-- A "nothing came out" answer permits another attempt on the same paper. It does
-- not restore a leaf to the book's free pool. B4's printed/printing transitions use this trigger too.
CREATE FUNCTION app._instrument_leaf_transition() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (NEW.id,NEW.company_id,NEW.book_id,NEW.number,NEW.bank_account_id,NEW.kind,NEW.series)
       IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.book_id,OLD.number,OLD.bank_account_id,OLD.kind,OLD.series) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  NEW.sent_to_printer := OLD.sent_to_printer OR NEW.state IN ('printing','printed','used');
  IF NEW.state <> OLD.state AND NOT (
       (OLD.state = 'free' AND NEW.state IN ('reserved','used','spoiled','lost'))
    OR (OLD.state = 'reserved' AND NEW.state IN ('printing','spoiled','lost'))
    OR (OLD.state = 'reserved' AND NEW.state = 'free' AND NOT OLD.sent_to_printer)
    OR (OLD.state = 'printing' AND NEW.state IN ('printed','reserved','spoiled'))
    OR (OLD.state = 'printed' AND NEW.state IN ('used','spoiled'))
  ) THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF OLD.issued_instrument_id IS NOT NULL AND NEW.issued_instrument_id IS DISTINCT FROM OLD.issued_instrument_id
     AND NOT (OLD.state='reserved' AND NEW.state='free' AND NOT OLD.sent_to_printer) THEN
    RAISE EXCEPTION 'instrument_unavailable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER instrument_leaf_transition BEFORE UPDATE ON public.instrument_leaves
  FOR EACH ROW EXECUTE FUNCTION app._instrument_leaf_transition();

-- B8 can add active transfer-order lines to this single reservation source.
CREATE FUNCTION app._instrument_reservations(p_document uuid) RETURNS TABLE(holder_id uuid, leaf_number text, gross_centimes bigint)
  LANGUAGE sql STABLE SET search_path = pg_catalog, app, public, pg_temp AS $$
  SELECT i.id,l.number,a.gross_centimes
    FROM public.issued_instrument_allocations a
    JOIN public.issued_instruments i ON (i.company_id,i.id)=(a.company_id,a.issued_instrument_id)
    LEFT JOIN public.instrument_leaves l ON (l.company_id,l.id)=(i.company_id,i.leaf_id)
   WHERE a.company_id=app.current_company_id() AND a.document_id=p_document AND NOT a.released AND i.state IN ('prepared','printed')
$$;

CREATE FUNCTION app.document_reserved(p_document uuid) RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  IF NOT EXISTS (SELECT 1 FROM public.supplier_invoices d WHERE d.company_id=app.current_company_id()
                  AND d.id=p_document AND d.kind IN ('invoice','opening')) THEN RAISE EXCEPTION 'not_found'; END IF;
  RETURN (SELECT coalesce(sum(r.gross_centimes),0)::bigint FROM app._instrument_reservations(p_document) r);
END $$;

-- Parse the same optional fiscal inputs as the supplier recorder. No tax arithmetic here:
-- the recorder at handover computes the final statutory amounts against the actual settlement date.
CREATE FUNCTION app._cheque_allocation_lines(p_lines jsonb) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE
  line jsonb; evidence jsonb; norm jsonb; parsed jsonb := '[]'; doc uuid; net bigint; gross bigint;
  cert text; exception_kind text; exception_ref text;
BEGIN
  PERFORM app._json_array(p_lines);
  IF jsonb_array_length(p_lines)>100 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    PERFORM app._json_keys(line,ARRAY['document_id','amount_centimes','fiscal']);
    doc := app._j_uuid(line,'document_id');
    net := app._j_bigint(line,'amount_centimes');
    evidence := coalesce(line->'fiscal','{}');
    PERFORM app._json_keys(evidence,ARRAY['gross_centimes','certificate_ref','cash_exception','exception_reference','between_traders']);
    gross := coalesce(app._j_bigint(evidence,'gross_centimes'),net);
    cert := app._j_text(evidence,'certificate_ref');
    exception_kind := app._j_text(evidence,'cash_exception');
    exception_ref := app._j_text(evidence,'exception_reference');
    IF doc IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(parsed) x WHERE x->>'document_id'=doc::text) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF net IS NULL OR net NOT BETWEEN 1 AND 1000000000000 OR gross NOT BETWEEN net AND 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF gross>net AND cert IS NULL THEN RAISE EXCEPTION 'ras_certificate_required'; END IF;
    IF char_length(cert)>180 OR char_length(exception_ref)>250
       OR exception_kind NOT IN ('RAW_AGRI','RETURNED_CHECK','DEPOT_BANCAIRE_JUSTIFIE') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    norm := jsonb_strip_nulls(jsonb_build_object(
      'gross_centimes',app._j_bigint(evidence,'gross_centimes'),'certificate_ref',cert,'cash_exception',exception_kind,
      'exception_reference',exception_ref,'between_traders',app._j_bool(evidence,'between_traders')));
    parsed := parsed || jsonb_build_array(jsonb_build_object('document_id',doc,'net',net,'gross',gross,'fiscal',norm));
  END LOOP;
  RETURN parsed;
END $$;

CREATE FUNCTION app.issued_save(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  ev uuid; h text; result uuid; paper uuid; previous_book uuid; new_book uuid; vendor uuid; expense uuid;
  b public.instrument_books; old_paper public.issued_instruments; leaf public.instrument_leaves;
  expense_row public.expenses;
  lines jsonb; line jsonb; doc uuid; bill public.supplier_invoices; taken bigint; holder text;
  amount bigint; payee text; lang text; city text; issued date; due date; cause_text text; drawer text; address_text text;
  supplier_name text; supplier_address text;
  want_leaf boolean; retained_leaf uuid;
BEGIN
  PERFORM app._cheque_require('cheques.prepare');
  PERFORM app._json_keys(p,ARRAY['client_event_id','id','book_id','supplier_id','expense_id','payee_name','amount_centimes',
    'words_lang','place','issue_date','due_date','cause','drawer_name','drawer_address','reserve_leaf','allocations']);
  ev := app._j_uuid(p,'client_event_id'); h := md5((p-'client_event_id')::text);
  result := app._event_begin(ev,'issued_instrument_save',h);
  IF result IS NOT NULL THEN RETURN result; END IF;
  paper := app._j_uuid(p,'id'); new_book := app._j_uuid(p,'book_id');
  vendor := app._j_uuid(p,'supplier_id'); expense := app._j_uuid(p,'expense_id');
  payee := app._j_text(p,'payee_name'); city := app._j_text(p,'place');
  amount := app._j_bigint(p,'amount_centimes'); lang := coalesce(app._j_text(p,'words_lang'),'fr');
  issued := app._j_date(p,'issue_date'); due := app._j_date(p,'due_date');
  cause_text := app._j_text(p,'cause'); drawer := app._j_text(p,'drawer_name'); address_text := app._j_text(p,'drawer_address');
  want_leaf := coalesce(app._j_bool(p,'reserve_leaf'),true);
  IF amount IS NULL OR amount NOT BETWEEN 1 AND 1000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF issued IS NULL OR issued>app.today() THEN RAISE EXCEPTION 'invalid_date'; END IF;
  IF city IS NULL OR char_length(city)>120 OR lang NOT IN ('fr','ar') OR char_length(cause_text)>250
     OR num_nonnulls(vendor,expense)>1 THEN RAISE EXCEPTION 'invalid_event'; END IF;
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
    INSERT INTO public.issued_instruments(company_id,kind,book_id,bank_account_id,supplier_id,expense_id,payee_name,amount_centimes,
      words_lang,place,issue_date,due_date,cause,drawer_name,drawer_address,prepared_by)
      VALUES(c,b.kind,b.id,b.bank_account_id,vendor,expense,payee,amount,lang,city,issued,due,cause_text,drawer,address_text,app.current_user_id())
      RETURNING id INTO paper;
  ELSE
    UPDATE public.issued_instruments SET kind=b.kind,book_id=b.id,bank_account_id=b.bank_account_id,leaf_id=retained_leaf,
      supplier_id=vendor,expense_id=expense,payee_name=payee,amount_centimes=amount,words_lang=lang,place=city,issue_date=issued,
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

CREATE FUNCTION app._issued_summary(i public.issued_instruments, p_leaf_number text) RETURNS jsonb
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('id',i.id,'kind',i.kind,'bookId',i.book_id,'leafId',i.leaf_id,'leafNumber',p_leaf_number,
    'bankAccountId',i.bank_account_id,'supplierId',i.supplier_id,'expenseId',i.expense_id,'payeeName',i.payee_name,
    'amountCentimes',i.amount_centimes,'wordsLang',i.words_lang,'place',i.place,'issueDate',i.issue_date,'dueDate',i.due_date,
    'state',i.state,'handwritten',i.handwritten,'outcome',i.outcome,'outcomeOn',i.outcome_on)
$$;

CREATE FUNCTION app.issued_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  RETURN (SELECT coalesce(jsonb_agg(app._issued_summary(i,l.number) ORDER BY i.prepared_at DESC,i.id),'[]')
            FROM public.issued_instruments i LEFT JOIN public.instrument_leaves l ON (l.company_id,l.id)=(i.company_id,i.leaf_id)
           WHERE i.company_id=app.current_company_id());
END $$;

CREATE FUNCTION app.issued_get(p_id uuid) RETURNS jsonb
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
    'cancelledAt',i.cancelled_at,'cancelReason',i.cancel_reason);
END $$;

CREATE FUNCTION app.issued_cancel(p_id uuid,p_reason text) RETURNS void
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
    IF l.state NOT IN ('reserved','printed') OR l.issued_instrument_id IS DISTINCT FROM i.id THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    IF l.state='printed' OR l.sent_to_printer THEN
      -- Cancelling a pristine draft is free. Giving up a leaf already sent to the printer records why it was spoiled.
      IF reason IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
      UPDATE public.instrument_leaves SET state='spoiled',spoiled_reason=reason,spoiled_by=app.current_user_id(),spoiled_at=now()
       WHERE company_id=c AND id=l.id;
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

CREATE FUNCTION app.instrument_leaf_void(p_id uuid,p_state text,p_reason text,p_photo_file_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE c uuid := app.current_company_id(); old_book uuid; l public.instrument_leaves; reason text := nullif(btrim(p_reason),'');
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  IF p_state IS NULL OR p_state NOT IN ('spoiled','lost') OR reason IS NULL OR char_length(reason)>500 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  SELECT x.book_id INTO old_book FROM public.instrument_leaves x WHERE x.company_id=c AND x.id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM b.id FROM public.instrument_books b WHERE (b.company_id,b.id)=(c,old_book) FOR UPDATE;
  SELECT x.* INTO STRICT l FROM public.instrument_leaves x WHERE (x.company_id,x.id)=(c,p_id);
  IF l.issued_instrument_id IS NOT NULL THEN
    PERFORM i.id FROM public.issued_instruments i WHERE (i.company_id,i.id)=(c,l.issued_instrument_id) FOR UPDATE;
  END IF;
  SELECT x.* INTO STRICT l FROM public.instrument_leaves x WHERE (x.company_id,x.id)=(c,p_id) FOR UPDATE;
  IF l.state=p_state AND l.spoiled_reason=reason AND l.photo_file_id IS NOT DISTINCT FROM p_photo_file_id THEN RETURN; END IF;
  IF l.state NOT IN ('free','reserved') THEN RAISE EXCEPTION 'instrument_unavailable'; END IF;
  -- Match the ordinary document read gate of 0116. A colleague can supply the photo;
  -- encrypted Drive/RH files, inbox attachments and employee faces use other access rules.
  IF p_photo_file_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.files f WHERE f.company_id=c AND f.id=p_photo_file_id
      AND f.kind='document' AND f.mime IN ('image/jpeg','image/png','image/webp')
      AND (app.has_permission('purchases.view') OR app.has_permission('sales.view') OR app.has_permission('expenses.view'))) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF l.state='reserved' THEN
    UPDATE public.issued_instruments SET leaf_id=NULL WHERE company_id=c AND id=l.issued_instrument_id AND leaf_id=l.id AND state='prepared';
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  END IF;
  UPDATE public.instrument_leaves SET state=p_state,spoiled_reason=reason,spoiled_by=app.current_user_id(),spoiled_at=now(),photo_file_id=p_photo_file_id
   WHERE company_id=c AND id=p_id;
  PERFORM app._cheque_refresh_book(c,old_book);
END $$;

DO $$
DECLARE signature text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'app._cheque_require(text)','app._cheque_book_json(public.instrument_books)','app._cheque_refresh_book(uuid,uuid)',
    'app._instrument_leaf_transition()','app._instrument_reservations(uuid)','app._cheque_allocation_lines(jsonb)',
    'app._issued_summary(public.issued_instruments,text)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner',signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user',signature);
  END LOOP;
  FOREACH signature IN ARRAY ARRAY[
    'app.instrument_book_accounts()','app.instrument_book_create(jsonb)','app.instrument_books_list()','app.instrument_book_get(uuid)',
    'app.issued_save(jsonb)','app.document_reserved(uuid)','app.issued_get(uuid)','app.issued_list()',
    'app.issued_cancel(uuid,text)','app.instrument_leaf_void(uuid,text,text,uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner',signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user',signature);
  END LOOP;
END $$;

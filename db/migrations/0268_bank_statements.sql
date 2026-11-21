-- sage-task-3. Existing company roles keep their current grants.
INSERT INTO public.permissions(code, requires, shop_safe, connector_safe) VALUES
  ('bank.view', ARRAY['cash.view','payments.view','supplier_payments.view'], false, false),
  ('bank.import', ARRAY['bank.view'], false, false),
  ('bank.reconcile', ARRAY['bank.view','payments.record','supplier_payments.record'], false, false);
INSERT INTO public.template_role_permissions(template_key,permission_code)
SELECT role_key, code FROM unnest(ARRAY['finance','admin']) role_key
CROSS JOIN unnest(ARRAY['bank.view','bank.import','bank.reconcile']) code;

-- Account existence for the bank grid. The table still has no app_user grants and
-- the accounts management functions keep their own cash.manage guards.
CREATE POLICY statement_account_lookup ON public.bank_accounts FOR SELECT TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('bank.view')));

CREATE TABLE public.bank_statements (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end >= period_start),
  opening_centimes bigint NOT NULL,
  closing_centimes bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('proposed','needs_check','balanced','reconciled','void')),
  checks jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(checks) = 'array'),
  parser text NOT NULL,
  file_sha256 text CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id,id),
  FOREIGN KEY (company_id,account_id) REFERENCES public.bank_accounts(company_id,id),
  FOREIGN KEY (company_id,created_by) REFERENCES public.memberships(company_id,user_id)
);
CREATE UNIQUE INDEX bank_statements_file ON public.bank_statements(company_id,account_id,file_sha256)
  WHERE file_sha256 IS NOT NULL AND status<>'void';
CREATE INDEX bank_statements_period ON public.bank_statements(company_id,account_id,period_end);

CREATE TABLE public.bank_statement_lines (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  statement_id uuid NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  booked_on date NOT NULL,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 2000),
  amount_centimes bigint NOT NULL CHECK (amount_centimes <> 0),
  printed_centimes bigint,
  personal boolean NOT NULL,
  keyword_flag boolean NOT NULL,
  accountant_review boolean NOT NULL CHECK (NOT keyword_flag OR accountant_review),
  line_hash bytea NOT NULL,
  PRIMARY KEY (company_id,id),
  UNIQUE (company_id,statement_id,line_no),
  FOREIGN KEY (company_id,statement_id) REFERENCES public.bank_statements(company_id,id)
);
CREATE INDEX bank_lines_duplicate ON public.bank_statement_lines(company_id,line_hash);
DO $$
DECLARE tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['bank_statements','bank_statement_lines'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner',tb);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tb);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',tb);
    EXECUTE format('CREATE POLICY company_bank ON public.%I TO app_owner USING
      (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission(''bank.view'')))',tb);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user',tb);
    EXECUTE format('CREATE TRIGGER prevent_delete BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable()',tb);
    EXECUTE format('CREATE TRIGGER prevent_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable()',tb);
    INSERT INTO public.audit_read_rules VALUES (tb,'bank.view');
  END LOOP;
END $$;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.bank_statements
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.bank_statement_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('label','line_hash');
CREATE TRIGGER immutable_line BEFORE UPDATE ON public.bank_statement_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('personal','accountant_review','keyword_flag');
CREATE TRIGGER immutable_statement BEFORE UPDATE ON public.bank_statements
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('status','checks');

CREATE FUNCTION app.bank_statements_list() RETURNS TABLE
  (id uuid, account_id uuid, period_start date, period_end date, opening_centimes bigint,
   closing_centimes bigint, status text, checks jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app.require_permission('bank.view');
  RETURN QUERY SELECT s.id,s.account_id,s.period_start,s.period_end,s.opening_centimes,s.closing_centimes,s.status,s.checks
    FROM public.bank_statements s WHERE s.company_id = app.current_company_id() ORDER BY s.period_end DESC,s.id;
END $$;

CREATE FUNCTION app.bank_lines(p_statement uuid) RETURNS TABLE
  (id uuid, line_no integer, booked_on date, label text, amount_centimes bigint, printed_centimes bigint, accountant_review boolean, keyword_flag boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app.require_permission('bank.view');
  RETURN QUERY SELECT l.id,l.line_no,l.booked_on,
    CASE WHEN l.personal AND NOT EXISTS (
      SELECT FROM public.permissions p WHERE p.code='payroll.view' AND app.has_permission(p.code)
    ) THEN 'Virement — masqué' ELSE l.label END,
    l.amount_centimes,l.printed_centimes,l.accountant_review,l.keyword_flag FROM public.bank_statement_lines l
    WHERE l.company_id = app.current_company_id() AND l.statement_id=p_statement ORDER BY l.line_no;
END $$;

-- Typed grid, shared by manual entry and the CSV/XLSX preview. The database
-- derives every hash, privacy flag and check. Source file bytes never enter SQL.
CREATE FUNCTION app.bank_statement_grid_once(p_event uuid,p_account uuid,p_start date,p_end date,
  p_open bigint,p_close bigint,p_rows jsonb,p_file_sha256 text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  h text := encode(sha256(convert_to(jsonb_build_array(p_account,p_start,p_end,p_open,p_close,p_rows,p_file_sha256)::text,'UTF8')),'hex');
  v uuid;
  issues jsonb := '[]';
  balance numeric := p_open;
  previous bigint;
  line jsonb;
  pos integer := 0;
  day date;
  amount bigint;
  printed bigint;
  description text;
  normalized_label text;
  digest bytea;
  private_line boolean;
  keyword_flag boolean;
  employee_tokens text[];
BEGIN
  PERFORM app.require_permission('bank.import');
  v := app._event_begin(p_event,'bank_statement_grid',h);
  IF v IS NOT NULL THEN RETURN v; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end OR p_open IS NULL OR p_close IS NULL
     OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF jsonb_array_length(p_rows) > 5000 THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF NOT EXISTS (SELECT FROM public.bank_accounts a WHERE a.company_id=c AND a.id=p_account AND a.active)
    THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text||p_account::text,268));
  IF p_file_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF EXISTS (SELECT FROM public.bank_statements WHERE company_id=c AND account_id=p_account
    AND file_sha256=p_file_sha256 AND status<>'void') THEN RAISE EXCEPTION 'duplicate_document'; END IF;
  SELECT s.closing_centimes INTO previous FROM public.bank_statements s
    WHERE s.company_id=c AND s.account_id=p_account AND s.period_end<p_start AND s.status IN ('balanced','reconciled')
    ORDER BY s.period_end DESC,s.id LIMIT 1;
  IF previous IS NOT NULL AND previous<>p_open THEN
    issues := issues || jsonb_build_object('issue','opening','gap',(p_open::numeric-previous)::text);
  END IF;
  IF EXISTS (SELECT FROM public.bank_statements s WHERE s.company_id=c AND s.account_id=p_account
      AND s.status IN ('balanced','reconciled') AND s.period_end>=p_start) THEN
    issues := issues || jsonb_build_object('issue','sequence');
  END IF;
  INSERT INTO public.bank_statements(company_id,account_id,period_start,period_end,opening_centimes,closing_centimes,status,parser,file_sha256,created_by)
    VALUES(c,p_account,p_start,p_end,p_open,p_close,'proposed','grid',p_file_sha256,app.current_user_id()) RETURNING id INTO v;
  SELECT array_agg(DISTINCT token) INTO employee_tokens FROM public.employees e
    CROSS JOIN LATERAL regexp_split_to_table(lower(e.display_name),'[^[:alnum:]]+') token
    WHERE e.company_id=c AND token<>'';
  FOR line IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    pos := pos+1;
    IF jsonb_typeof(line) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_input'; END IF;
    IF jsonb_array_length(line)<>4 OR (line->>0) IS NULL OR (line->>0) !~ '^\d{4}-\d{2}-\d{2}$'
       OR jsonb_typeof(line->1)<>'string' OR length(btrim(line->>1)) NOT BETWEEN 1 AND 2000
       OR coalesce(line->>2,'') !~ '^-?[0-9]{1,19}$' OR (line->>3) !~ '^-?[0-9]{1,19}$' THEN
       RAISE EXCEPTION 'invalid_input';
    END IF;
    day := (line->>0)::date; description := btrim(line->>1);
    amount := (line->>2)::bigint; printed := (line->>3)::bigint;
    IF amount=0 THEN RAISE EXCEPTION 'invalid_input'; END IF;
    digest := sha256(convert_to(jsonb_build_array(day,amount,lower(regexp_replace(description,'[[:space:]]+',' ','g')))::text,'UTF8'));
    IF EXISTS (SELECT FROM public.bank_statement_lines l JOIN public.bank_statements s
      ON (s.company_id,s.id)=(l.company_id,l.statement_id)
      WHERE l.company_id=c AND s.account_id=p_account AND s.id<>v AND s.status<>'void'
      AND l.line_hash=digest) THEN RAISE EXCEPTION 'duplicate_document'; END IF;
    -- Classify the original before discarding any RIB. Store only the routing flag.
    keyword_flag := translate(lower(description),'àâéèêëîïôùûç','aaeeeeiiouuc') ~
      '\m(frais|commissions?|agios|cnss|impots?|taxes?|escompte|tva|timbre|dgi|remboursement[[:space:]]+(de[[:space:]]+)?pret|ech[[:space:]]+pret|echeance[[:space:]]+(de[[:space:]]+)?(pret|credit|emprunt))\M';
    -- No employee RIB field exists on main. Mask RIB-like numbers for every
    -- viewer, including payroll, and discard the original digits from labels.
    normalized_label := translate(description,'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹０１２３４５６７８９','012345678901234567890123456789');
    private_line := normalized_label ~ '\m[A-Z]{2}[0-9]{2}([A-Z0-9]{11,30}|([ -][A-Z0-9]{4}){2}[ -][A-Z0-9]{3}([ -]?[A-Z0-9]){0,19})\M'
      OR normalized_label ~* '\m(compte|rib|iban)\M[[:space:]#:.-]*(n[°º][[:space:]]*)?[0-9]([ .-]?[0-9]){9,}'
      OR normalized_label ~ '[0-9]([^[:alnum:]]*[0-9]){23}';
    IF private_line THEN description := 'Virement — masqué'; END IF;
    private_line := private_line OR description LIKE '%Virement — masqué%' OR coalesce(employee_tokens && regexp_split_to_array(lower(description),'[^[:alnum:]]+'),false);
    INSERT INTO public.bank_statement_lines(company_id,statement_id,line_no,booked_on,label,amount_centimes,printed_centimes,personal,keyword_flag,accountant_review,line_hash)
      VALUES(c,v,pos,day,description,amount,printed,private_line,keyword_flag,keyword_flag,digest);
    balance := balance+amount;
    IF day NOT BETWEEN p_start AND p_end THEN issues := issues || jsonb_build_object('issue','date','line',pos); END IF;
    IF printed<>balance THEN issues := issues || jsonb_build_object('issue','running','line',pos,'gap',(printed-balance)::text); END IF;
  END LOOP;
  IF p_close<>balance THEN issues := issues || jsonb_build_object('issue','closing','gap',(p_close-balance)::text); END IF;
  UPDATE public.bank_statements SET checks=issues,status=CASE WHEN issues='[]' THEN 'balanced' ELSE 'needs_check' END
    WHERE company_id=c AND id=v;
  RETURN app._event_end(p_event,'bank_statement_grid',h,v);
EXCEPTION WHEN datetime_field_overflow OR numeric_value_out_of_range THEN RAISE EXCEPTION 'invalid_input';
END $$;

DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['app.bank_lines(uuid)','app.bank_statements_list()',
    'app.bank_statement_grid_once(uuid,uuid,date,date,bigint,bigint,jsonb,text)'] LOOP
    EXECUTE 'ALTER FUNCTION '||fn||' OWNER TO app_owner';
    EXECUTE 'REVOKE ALL ON FUNCTION '||fn||' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION '||fn||' TO app_user';
  END LOOP;
END $$;

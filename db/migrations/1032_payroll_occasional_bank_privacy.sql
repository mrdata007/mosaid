-- W4-4 (Fable review, SHOULD 5): a bank line naming an occasional payee is "personal", like a line naming an employee
-- (0268): app.bank_lines then shows it as 'Virement — masqué' to a bank.view holder without payroll.view (and to AI).
--
-- The payee table is behind the payroll wall (forced RLS, payroll.view), so the bank import (bank.manage) cannot read
-- it. Its name TOKENS are kept apart for this flag only: occasional_payee_name_tokens, written by a trigger on
-- occasional_payees, read only by the definer import function (RLS on, the payroll policy shape: payroll.view, the
-- company switch and the AI-channel term; NO grant to app_user). The import starts with app._payroll_wall().
-- Tokens are lower-case, unaccented, 3 characters or more (a bank label has no accents). A line is flagged only when it
-- is an OUTFLOW and ONE payee has at least two of its tokens in it (its only token for a one-word name), matched per
-- payee: a receipt or a supplier line sharing one first name stays unflagged (the flag is one-way, and a personal line
-- gets no match proposals (0269) and no bounce detection (0270)).
--
-- Restated: app.bank_statement_grid_once from 0268_bank_statements.sql:104 (its only definition). Two changes: the payroll
-- wall first (it now reads payroll data), + the payee tokens in the personal flag. OWNER / REVOKE / GRANT restated.

CREATE TABLE public.occasional_payee_name_tokens (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  payee_id uuid NOT NULL,
  token text NOT NULL CHECK (token ~ '^[[:alnum:]]{3,}$'),
  PRIMARY KEY (company_id, payee_id, token),
  FOREIGN KEY (company_id, payee_id) REFERENCES public.occasional_payees (company_id, id)
);
CREATE INDEX occasional_payee_name_tokens_company ON public.occasional_payee_name_tokens (company_id, token);
ALTER TABLE public.occasional_payee_name_tokens OWNER TO app_owner;
ALTER TABLE public.occasional_payee_name_tokens ENABLE ROW LEVEL SECURITY;
CREATE POLICY occasional_payee_name_tokens_select ON public.occasional_payee_name_tokens FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.occasional_payee_name_tokens FROM PUBLIC, app_user;

-- The payee's name -> its tokens (replaced on each name change; a payee is never deleted).
CREATE FUNCTION app.tg_occasional_payee_tokens() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  DELETE FROM public.occasional_payee_name_tokens t WHERE t.company_id = NEW.company_id AND t.payee_id = NEW.id;
  INSERT INTO public.occasional_payee_name_tokens (company_id, payee_id, token)
  SELECT DISTINCT NEW.company_id, NEW.id, x.token
    FROM regexp_split_to_table(translate(lower(NEW.full_name), 'àâäéèêëîïôöùûüç', 'aaaeeeeiioouuuc'), '[^[:alnum:]]+') AS x (token)
   WHERE char_length(x.token) >= 3;
  RETURN NULL;
END $$;
ALTER FUNCTION app.tg_occasional_payee_tokens() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_occasional_payee_tokens() FROM PUBLIC, app_user;
CREATE TRIGGER occasional_payee_tokens AFTER INSERT OR UPDATE OF full_name ON public.occasional_payees
  FOR EACH ROW EXECUTE FUNCTION app.tg_occasional_payee_tokens();

CREATE OR REPLACE FUNCTION app.bank_statement_grid_once(p_event uuid,p_account uuid,p_start date,p_end date,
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
  label_tokens text[];
BEGIN
  -- W4-4 (1032): this import now reads the payees' name tokens (payroll data): never on an AI channel or a connector
  -- (app._payroll_wall, 0950), like app.bank_lines. A bank import is never an AI action (no model tool runs it).
  PERFORM app._payroll_wall();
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
    -- W4-4 (1032): an OUTFLOW naming one occasional payee: at least two of that payee's tokens in the label (its only
    -- token for a one-word name). Per payee, never a pooled list: a receipt or a supplier line sharing one first name
    -- keeps its match proposals and bounce detection (Fable re-check).
    IF NOT private_line AND amount < 0 THEN
      label_tokens := regexp_split_to_array(translate(lower(description),'àâäéèêëîïôöùûüç','aaaeeeeiioouuuc'),'[^[:alnum:]]+');
      private_line := EXISTS (
        SELECT 1 FROM public.occasional_payee_name_tokens t
         WHERE t.company_id=c
         GROUP BY t.payee_id
        HAVING count(*) FILTER (WHERE t.token = ANY (label_tokens)) >= least(2, count(*)));
    END IF;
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

ALTER FUNCTION app.bank_statement_grid_once(uuid,uuid,date,date,bigint,bigint,jsonb,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.bank_statement_grid_once(uuid,uuid,date,date,bigint,bigint,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bank_statement_grid_once(uuid,uuid,date,date,bigint,bigint,jsonb,text) TO app_user;

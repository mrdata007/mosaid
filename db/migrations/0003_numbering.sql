-- 0003: gap-free document numbers, one counter per (company, doc_type, year).
--
-- app.next_document_number takes the counter row lock in ONE statement and keeps it until the
-- caller's transaction ends. It is gap-free ONLY because it runs inside the same transaction that
-- inserts the document: a rollback gives the number back, and a parallel caller waits on the lock.
-- So EXECUTE is not granted to app_user; only document-creating functions (owned by app_owner,
-- e.g. app.create_production_run, app.create_project, later invoices) call it.
-- The caller passes the year (server date in Africa/Casablanca).
-- How the number is printed on a legal document is Plan 3 [Verify].

CREATE TABLE public.document_counters (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  doc_type    text NOT NULL CHECK (doc_type ~ '^[a-z_]+$'),
  year        integer NOT NULL,
  last_number integer NOT NULL CHECK (last_number >= 1),
  PRIMARY KEY (company_id, doc_type, year)
);
ALTER TABLE public.document_counters OWNER TO app_owner;

-- SECURITY INVOKER on purpose: it takes p_company_id from its caller (a SECURITY DEFINER document
-- function that has already checked app.current_company_id()), and app_user cannot call it.
CREATE FUNCTION app.next_document_number(p_company_id uuid, p_doc_type text, p_year integer) RETURNS integer
  LANGUAGE sql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.document_counters AS dc (company_id, doc_type, year, last_number)
    VALUES (p_company_id, p_doc_type, p_year, 1)
    ON CONFLICT (company_id, doc_type, year)
    DO UPDATE SET last_number = dc.last_number + 1
    RETURNING dc.last_number
  $$;
ALTER FUNCTION app.next_document_number(uuid, text, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.next_document_number(uuid, text, integer) FROM PUBLIC;

-- Read-only for owner, office and checker of the current company. No writes for app_user.
ALTER TABLE public.document_counters ENABLE ROW LEVEL SECURITY;
CREATE POLICY document_counters_select ON public.document_counters FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.current_role()) IN ('owner', 'office', 'checker')
  );
GRANT SELECT ON public.document_counters TO app_user;

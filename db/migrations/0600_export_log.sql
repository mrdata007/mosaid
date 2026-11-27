CREATE TABLE public.export_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL CHECK (kind IN ('list', 'report', 'accountant')),
  target text NOT NULL CHECK (length(target) BETWEEN 1 AND 100),
  params jsonb NOT NULL CHECK (jsonb_typeof(params) = 'object'),
  format text NOT NULL CHECK (format IN ('csv', 'xlsx', 'pdf')),
  lang text NOT NULL CHECK (lang IN ('fr', 'ar')),
  row_count integer NOT NULL CHECK (row_count BETWEEN 0 AND 50000),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships(company_id, user_id)
);
CREATE INDEX export_log_company_time ON public.export_log(company_id, created_at DESC);
ALTER TABLE public.export_log OWNER TO app_owner;
ALTER TABLE public.export_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY export_log_read ON public.export_log FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('audit.view')));
REVOKE ALL ON public.export_log FROM PUBLIC, app_user;
GRANT SELECT ON public.export_log TO app_user;

CREATE FUNCTION app.log_export(p_kind text, p_target text, p_params jsonb, p_format text, p_lang text, p_count integer)
  RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT app.require_member();
    INSERT INTO public.export_log(company_id, user_id, kind, target, params, format, lang, row_count)
    VALUES (app.current_company_id(), app.current_user_id(), p_kind, p_target, p_params, p_format, p_lang, p_count)
  $$;
ALTER FUNCTION app.log_export(text,text,jsonb,text,text,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.log_export(text,text,jsonb,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.log_export(text,text,jsonb,text,text,integer) TO app_user;

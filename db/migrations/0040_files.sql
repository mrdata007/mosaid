-- 0040: files (photos and scanned documents) — Plan 4 Task 5, design D6.
--
-- The bytes live on a disk volume behind the API (<FILES_DIR>/<company_id>/<file_id>); this table is
-- the record the API reads AS THE CALLER before it serves a file, so RLS decides who may see it:
--   kind catalog  : item / product / step / face / logo photos — every member of the company
--   kind material : material photos from the shop floor           — every member of the company
--   kind document : delivery notes, invoices, receipts (prices on them) — only with purchases.view,
--                   sales.view or expenses.view (one of the three: the row does not say which
--                   document it belongs to)
-- Written only through app.register_file (no table grant to app_user): any member may register a
-- file (a shop phone sends material photos and delivery-note photos); idempotent on the id, which
-- the phone makes before uploading, so an offline retry never makes a second row. Same id with
-- other content, another kind or another company -> invalid_event.
-- Not audited: a file row is written once and never changed (no update path exists).

CREATE TABLE public.files (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies (id),
  kind       text NOT NULL CHECK (kind IN ('catalog', 'material', 'document')),
  mime       text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  bytes      integer NOT NULL CHECK (bytes BETWEEN 1 AND 5242880),
  sha256     text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK (mime <> 'application/pdf' OR kind = 'document'),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX files_company_idx ON public.files (company_id, created_at);
ALTER TABLE public.files OWNER TO app_owner;
ALTER TABLE public.files ENABLE ROW LEVEL SECURITY;

CREATE POLICY files_select ON public.files FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND (
      kind <> 'document'
      OR (SELECT app.has_permission('purchases.view'))
      OR (SELECT app.has_permission('sales.view'))
      OR (SELECT app.has_permission('expenses.view'))
    )
  );
GRANT SELECT ON public.files TO app_user;

CREATE FUNCTION app.register_file(p_id uuid, p_kind text, p_mime text, p_bytes integer, p_sha256 text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    f public.files%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    IF p_id IS NULL
       OR p_kind IS NULL OR p_kind NOT IN ('catalog', 'material', 'document')
       OR p_mime IS NULL OR p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
       OR (p_mime = 'application/pdf' AND p_kind <> 'document')
       OR p_bytes IS NULL OR p_bytes < 1 OR p_bytes > 5242880
       OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by)
      VALUES (p_id, v_company, p_kind, p_mime, p_bytes, p_sha256, app.current_user_id())
      ON CONFLICT (id) DO NOTHING;
    IF FOUND THEN
      RETURN p_id;
    END IF;
    -- Already there (a retry, or a clash): the very same file of the same company, or refused.
    SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    IF f.company_id <> v_company OR f.kind <> p_kind OR f.mime <> p_mime OR f.bytes <> p_bytes OR f.sha256 <> p_sha256 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN p_id;
  END
  $$;
ALTER FUNCTION app.register_file(uuid, text, text, integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.register_file(uuid, text, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.register_file(uuid, text, text, integer, text) TO app_user;

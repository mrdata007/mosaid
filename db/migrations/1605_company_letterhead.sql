-- 1605: a company's A4 letterhead picture, drawn behind every page of the documents it prints.
-- Its own table (not company_onboarding_metadata): that one is readable with company.edit only, while every member who
-- may print a document needs the letterhead. Forced RLS, one policy for the definer functions, no app_user privilege.
-- The picture itself is checked by the server BEFORE it is set here (api/src/files/letterhead-image.ts: type from the
-- bytes, A4 shape, pixels, weight); this function checks the right, the company, the kind and the type.
CREATE TABLE public.company_letterheads (
  company_id uuid PRIMARY KEY REFERENCES public.companies (id) ON DELETE CASCADE,
  file_id uuid NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, file_id) REFERENCES public.files (company_id, id),
  FOREIGN KEY (company_id, updated_by) REFERENCES app.company_record_actors (company_id, user_id)
);
ALTER TABLE public.company_letterheads OWNER TO app_owner;
ALTER TABLE public.company_letterheads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_letterheads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_letterheads FROM PUBLIC, app_user;

-- Read: the caller's company; or, with nobody signed in, the exact company a portal / mailer function just verified
-- (portal.company_id, as in 1250). Write: company.edit in the caller's company.
CREATE POLICY company_letterheads_company ON public.company_letterheads FOR ALL TO app_owner
  USING (
    company_id = (SELECT app.current_company_id())
    OR (
      nullif(current_setting('app.user_id', true), '') IS NULL
      AND nullif(current_setting('portal.company_id', true), '') IS NOT NULL
      AND company_id = nullif(current_setting('portal.company_id', true), '')::uuid
    )
  )
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('company.edit')));

-- What a print needs: the picture and the company's own legal line (the footer of papers that carry no full legal block).
-- NULL: no letterhead. Any member: these are the mentions printed on every document the company hands out.
CREATE FUNCTION app.company_letterhead() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v jsonb;
  BEGIN
    PERFORM app.require_member();
    SELECT jsonb_build_object(
             'companyId', m.company_id,
             'fileId', m.file_id,
             'companyName', c.name,
             'legal', (SELECT jsonb_build_object('legal_name', d.legal_name, 'legal_form', d.legal_form, 'capital', d.capital_text, 'ice', d.ice,
                                                 'if', d.tax_id, 'rc', d.trade_register, 'trade_register_city', d.trade_register_city,
                                                 'patente', d.professional_tax, 'cnss', d.cnss_number,
                                                 'address', d.address, 'city', d.city, 'phone', d.phone, 'email', d.email)
                         FROM public.company_legal_details d WHERE d.company_id = m.company_id))
      INTO v
      FROM public.company_letterheads m
      JOIN public.companies c ON c.id = m.company_id
     WHERE m.company_id = app.current_company_id();
    RETURN v;
  END
  $$;

-- NULL removes the letterhead (the file row stays, as for the logo).
CREATE FUNCTION app.company_set_letterhead(p_file uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_permission('company.edit');
    c := app.current_company_id();
    IF p_file IS NULL THEN
      DELETE FROM public.company_letterheads WHERE company_id = c;
      RETURN true;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.files f
       WHERE f.company_id = c AND f.id = p_file AND f.kind = 'catalog'
         AND f.mime IN ('image/png', 'image/jpeg') AND f.enc = 'none'
    ) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.company_letterheads AS m (company_id, file_id, updated_by)
    VALUES (c, p_file, app.current_user_id())
    ON CONFLICT (company_id) DO UPDATE SET file_id = excluded.file_id, updated_by = excluded.updated_by, updated_at = now();
    RETURN true;
  END
  $$;

ALTER FUNCTION app.company_letterhead() OWNER TO app_owner;
ALTER FUNCTION app.company_set_letterhead(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.company_letterhead(), app.company_set_letterhead(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_letterhead(), app.company_set_letterhead(uuid) TO app_user;

-- The customer portal prints the same invoice PDF: the letterhead of the verified session's company.
CREATE FUNCTION portal.company_letterhead(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_file uuid;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);
    PERFORM set_config('portal.company_id', v.company_id::text, true);
    SELECT m.file_id INTO v_file FROM public.company_letterheads m WHERE m.company_id = v.company_id;
    PERFORM set_config('portal.company_id', '', true);
    IF v_file IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN jsonb_build_object('companyId', v.company_id, 'fileId', v_file);
  END
  $$;
ALTER FUNCTION portal.company_letterhead(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.company_letterhead(text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.company_letterhead(text) TO app_portal;

-- The automatic reminders attach the invoice PDF (the mail job, nobody signed in; same role as 1202's PDF source).
CREATE FUNCTION app.collection_letterhead(p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_file uuid;
  BEGIN
    IF p_company IS NULL THEN
      RETURN NULL;
    END IF;
    PERFORM set_config('portal.company_id', p_company::text, true);
    SELECT m.file_id INTO v_file FROM public.company_letterheads m WHERE m.company_id = p_company;
    PERFORM set_config('portal.company_id', '', true);
    IF v_file IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN jsonb_build_object('companyId', p_company, 'fileId', v_file);
  END
  $$;
ALTER FUNCTION app.collection_letterhead(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.collection_letterhead(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.collection_letterhead(uuid) TO app_mailer;

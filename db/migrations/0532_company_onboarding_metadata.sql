-- Company setup metadata is independent of the legal row used in seller snapshots and Checker revisions.
CREATE TABLE public.company_onboarding_metadata (
  company_id uuid PRIMARY KEY REFERENCES public.companies (id) ON DELETE CASCADE,
  logo_file_id uuid,
  vat_label text,
  FOREIGN KEY (company_id, logo_file_id) REFERENCES public.files (company_id, id),
  CHECK (char_length(vat_label) BETWEEN 1 AND 120)
);
ALTER TABLE public.company_onboarding_metadata OWNER TO app_owner;
ALTER TABLE public.company_onboarding_metadata ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION app.company_onboarding_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    m public.company_onboarding_metadata%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('company.edit');
    SELECT * INTO m FROM public.company_onboarding_metadata WHERE company_id = app.current_company_id();
    RETURN jsonb_build_object('logoFileId', m.logo_file_id, 'vatLabel', m.vat_label);
  END
  $$;

CREATE FUNCTION app.company_set_onboarding(p jsonb) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    c uuid;
    logo uuid;
    vat text;
  BEGIN
    PERFORM app.require_permission('company.edit');
    c := app.current_company_id();

    IF p IS NULL OR jsonb_typeof(p) <> 'object' OR p = '{}'::jsonb
       OR p - ARRAY['logoFileId', 'vatLabel'] <> '{}'::jsonb
       OR jsonb_typeof(p -> 'logoFileId') NOT IN ('string', 'null')
       OR jsonb_typeof(p -> 'vatLabel') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    IF p ->> 'logoFileId' IS NOT NULL THEN
      IF (p ->> 'logoFileId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      logo := (p ->> 'logoFileId')::uuid;
      IF NOT EXISTS (
        SELECT 1 FROM public.files f
         WHERE f.company_id = c AND f.id = logo AND f.kind = 'catalog'
           AND f.mime IN ('image/png', 'image/jpeg', 'image/webp') AND f.enc = 'none'
      ) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    IF p ->> 'vatLabel' IS NOT NULL THEN
      vat := btrim(p ->> 'vatLabel');
      IF char_length(vat) NOT BETWEEN 1 AND 120
         OR vat ~ U&'[\0001-\001F\007F-\009F]'
         OR vat ~ U&'^[ \00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;

    INSERT INTO public.company_onboarding_metadata AS m (company_id, logo_file_id, vat_label)
    VALUES (c, logo, vat)
    ON CONFLICT (company_id) DO UPDATE SET
      logo_file_id = CASE WHEN p ? 'logoFileId' THEN excluded.logo_file_id ELSE m.logo_file_id END,
      vat_label = CASE WHEN p ? 'vatLabel' THEN excluded.vat_label ELSE m.vat_label END;
    RETURN true;
  END
  $$;

ALTER FUNCTION app.company_onboarding_get() OWNER TO app_owner;
ALTER FUNCTION app.company_set_onboarding(jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.company_onboarding_get(), app.company_set_onboarding(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_onboarding_get(), app.company_set_onboarding(jsonb) TO app_user;

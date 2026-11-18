-- 0048: review fix (Sonnet M1, PDF file-id poisoning). A file id that already exists is only
-- "the same file again" for the person who registered it: another person (even in the same company,
-- even with the same bytes) -> invalid_event. Together with server PDF ids that are an HMAC of a
-- server secret (api/src/pdf/routes.ts), nobody can place a file where the server will put a PDF.
-- Otherwise exactly 0041's register_file.

CREATE OR REPLACE FUNCTION app.register_file(p_id uuid, p_kind text, p_mime text, p_bytes integer, p_sha256 text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    f public.files%ROWTYPE;
    v_n integer;
    v_total bigint;
    v_un integer;
    v_utotal bigint;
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
    SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    IF NOT FOUND THEN
      -- A new file: within the company's cap over the last 24 hours (serialised per company, so
      -- parallel uploads cannot all pass the same count).
      PERFORM pg_advisory_xact_lock(hashtext('files_quota'), hashtext(v_company::text));
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_n, v_total
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_at > now() - interval '24 hours';
      IF v_n >= 500 OR v_total + p_bytes > 1073741824 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      -- And per person (one member or a stolen shop phone cannot use up the company's window).
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_un, v_utotal
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_by = app.current_user_id()
         AND x.created_at > now() - interval '24 hours';
      IF v_un >= 100 OR v_utotal + p_bytes > 209715200 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by)
        VALUES (p_id, v_company, p_kind, p_mime, p_bytes, p_sha256, app.current_user_id())
        ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN
        RETURN p_id;
      END IF;
      SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    END IF;
    -- Already there (a retry, or a clash): the very same file of the same company, or refused.
    IF f.company_id <> v_company OR f.created_by <> app.current_user_id()
       OR f.kind <> p_kind OR f.mime <> p_mime OR f.bytes <> p_bytes OR f.sha256 <> p_sha256 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN p_id;
  END
  $$;

-- 0191_demo_request_fns: the only writer and the only reader of public.demo_requests (0190).
--
-- auth.submit_demo_request(...) -> 'received' | 'already_received'
--   SECURITY DEFINER, owner app_owner, EXECUTE for app_auth only (the public route runs
--   SET LOCAL ROLE app_auth, like /healthz). Checks every value again, normalises (trim, lower-case
--   e-mail, empty optional -> NULL), then: same e-mail + same ICE stored in the last 24 hours ->
--   nothing stored, 'already_received'. A transaction advisory lock on (e-mail, ICE) makes two
--   identical requests sent at the same moment store one row. Returns no stored value.
--   Any bad value -> RAISE 'invalid_input' (the API answers 400 invalid_input).
--
-- app.admin_list_demo_requests(p_since timestamptz) -> rows, newest first
--   SECURITY DEFINER, owner app_owner, EXECUTE revoked from PUBLIC and granted to nobody: only the
--   admin (migration) login calls it, through `npm --prefix api run demo-requests`.

CREATE FUNCTION auth.submit_demo_request(
  p_first_name text, p_last_name text, p_email text, p_company_size text,
  p_company_name text, p_ice text, p_job_role text, p_heard_from text
) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_first text := btrim(coalesce(p_first_name, ''));
    v_last text := btrim(coalesce(p_last_name, ''));
    v_email text := lower(btrim(coalesce(p_email, '')));
    v_company text := btrim(coalesce(p_company_name, ''));
    v_ice text := btrim(coalesce(p_ice, ''));
    v_role text := nullif(btrim(coalesce(p_job_role, '')), '');
    v_heard text := nullif(btrim(coalesce(p_heard_from, '')), '');
  BEGIN
    IF length(v_first) NOT BETWEEN 1 AND 80 OR length(v_last) NOT BETWEEN 1 AND 80
       OR length(v_email) NOT BETWEEN 3 AND 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
       OR p_company_size IS NULL OR p_company_size NOT IN ('1-10', '11-50', '51-200', '200+')
       OR length(v_company) NOT BETWEEN 2 AND 160
       OR v_ice !~ '^[0-9]{15}$'
       OR (v_role IS NOT NULL AND length(v_role) > 120)
       OR (v_heard IS NOT NULL AND length(v_heard) > 200) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- Two identical requests at the same moment: the second waits here, then sees the first.
    PERFORM pg_advisory_xact_lock(hashtext('demo_request:' || v_email || ':' || v_ice));

    IF EXISTS (
      SELECT 1 FROM public.demo_requests d
       WHERE d.email = v_email AND d.ice = v_ice AND d.created_at > now() - interval '24 hours'
    ) THEN
      RETURN 'already_received';
    END IF;

    INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice, job_role, heard_from)
    VALUES (v_first, v_last, v_email, p_company_size, v_company, v_ice, v_role, v_heard);
    RETURN 'received';
  END;
  $$;

CREATE FUNCTION app.admin_list_demo_requests(p_since timestamptz)
  RETURNS TABLE (
    created_at timestamptz, first_name text, last_name text, email text, company_size text,
    company_name text, ice text, job_role text, heard_from text
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT d.created_at, d.first_name, d.last_name, d.email, d.company_size, d.company_name, d.ice, d.job_role, d.heard_from
      FROM public.demo_requests d
     WHERE p_since IS NULL OR d.created_at >= p_since
     ORDER BY d.created_at DESC, d.id
  $$;

ALTER FUNCTION auth.submit_demo_request(text, text, text, text, text, text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.admin_list_demo_requests(timestamptz) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.submit_demo_request(text, text, text, text, text, text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.admin_list_demo_requests(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.submit_demo_request(text, text, text, text, text, text, text, text) TO app_auth;

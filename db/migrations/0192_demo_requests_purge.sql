-- 0192_demo_requests_purge: demo requests (0190) are kept 12 months, then deleted (Ali, 2026-11-20;
-- law 09-08: no longer than needed). REVIEW STOP: permanent deletion of personal data.
--
-- app.purge_demo_requests(p_dry_run, p_now) -> number of rows older than 12 months at p_now
--   (created_at < p_now - interval '12 months'). p_dry_run = true: counts only, deletes nothing.
--   SECURITY DEFINER, owner app_owner (the table's owner-only policy lets it delete), EXECUTE revoked
--   from PUBLIC and granted to nobody: only the admin (migration) login runs it, nightly through
--   `deploy/mosaid.sh purge-demo-requests` (systemd mosaid-purge-demo-requests.timer) or by hand with
--   `npm --prefix api run purge-demo-requests -- [--dry-run]`. Returns a count, never a row.
--   p_now is for tests; the job passes now().

CREATE FUNCTION app.purge_demo_requests(p_dry_run boolean, p_now timestamptz) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_cut timestamptz := coalesce(p_now, now()) - interval '12 months';
    v_n integer;
  BEGIN
    IF coalesce(p_dry_run, true) THEN
      SELECT count(*)::int INTO v_n FROM public.demo_requests d WHERE d.created_at < v_cut;
      RETURN v_n;
    END IF;
    DELETE FROM public.demo_requests d WHERE d.created_at < v_cut;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
  END;
  $$;

ALTER FUNCTION app.purge_demo_requests(boolean, timestamptz) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.purge_demo_requests(boolean, timestamptz) FROM PUBLIC;

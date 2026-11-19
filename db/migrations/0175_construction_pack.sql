-- 0175: the construction pack switch (plan docs/superpowers/plans/2026-11-18-plan-construction.md §7:
-- "one company setting"; review ruling 4: the Chef de chantier role is hidden with the Chantiers tile).
--
-- 1. companies.construction_pack: is the construction layer on for this company (Chantiers, Pointage,
--    site stores and site requests, Marchés). Default ON (every company made before this file used
--    it, and the tests build construction companies). Backfill: OFF for a company whose trade sectors
--    (company_sectors, 0097) are known and none is 'btp' or 'amenagement' (a pure manufacturer or
--    wholesaler). A company with no sector row keeps ON.
-- 2. Turning it off HIDES, it never deletes: no row of any table is touched, and turning it on again
--    shows everything as it was. The switch itself is audited by the companies audit_row trigger (0010).
-- 3. app.construction_pack_codes(): the permission codes of the pack (sites.*, site_requests.draft,
--    attendance.*, tenders.*). While the pack is off, me.permissions leaves them out (the web then hides
--    the tiles, menus and home tiles that need them); the database's own permission checks are NOT
--    changed (the API refuses the pack's ops instead: 403 pack_off, api/src/executor.ts, op list in
--    contract/src/ops/pack.ts).
-- 4. app.construction_pack_on(): the flag of the session's company (false when there is none).
-- 5. app.set_construction_pack(on): OWNER ONLY (forbidden_role otherwise), the contract asks a fresh PIN.
--    NULL -> invalid_event. Same value again -> no change (no audit row). Returns the value in force.
--
-- Error codes: forbidden_role, invalid_event.

ALTER TABLE public.companies ADD COLUMN construction_pack boolean NOT NULL DEFAULT true;
GRANT SELECT (construction_pack) ON public.companies TO app_user;

UPDATE public.companies c SET construction_pack = false
 WHERE EXISTS (SELECT 1 FROM public.company_sectors s WHERE s.company_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM public.company_sectors s WHERE s.company_id = c.id AND s.sector IN ('btp', 'amenagement'));

CREATE FUNCTION app.construction_pack_codes() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT ARRAY['sites.view', 'sites.view_all', 'sites.manage', 'site_requests.draft',
                 'attendance.draft', 'attendance.approve', 'tenders.view', 'tenders.manage', 'tenders.submit']
  $$;

CREATE FUNCTION app.construction_pack_on() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT c.construction_pack FROM public.companies c WHERE c.id = app.current_company_id()), false)
  $$;

CREATE FUNCTION app.set_construction_pack(p_on boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.companies SET construction_pack = p_on
     WHERE id = app.current_company_id() AND construction_pack IS DISTINCT FROM p_on;
    RETURN p_on;
  END
  $$;

ALTER FUNCTION app.construction_pack_codes() OWNER TO app_owner;
ALTER FUNCTION app.construction_pack_on() OWNER TO app_owner;
ALTER FUNCTION app.set_construction_pack(boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.construction_pack_codes() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.construction_pack_on() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_construction_pack(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.construction_pack_codes() TO app_user;
GRANT EXECUTE ON FUNCTION app.construction_pack_on() TO app_user;
GRANT EXECUTE ON FUNCTION app.set_construction_pack(boolean) TO app_user;

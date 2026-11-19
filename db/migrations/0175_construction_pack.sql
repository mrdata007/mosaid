-- 0175: the construction pack switch (plan docs/superpowers/plans/2026-11-18-plan-construction.md §7:
-- "one company setting"; review ruling 4: the Chef de chantier role is hidden with the Chantiers tile).
--
-- 1. companies.construction_pack: is the construction layer on for this company (Chantiers, Pointage,
--    site stores and site requests, Marchés). Ali (2026-11-19): the starting value follows the
--    company's activity = app._construction_pack_default(company): ON when a sector is 'btp' or
--    'amenagement', OFF when sectors are known and none is (a pure manufacturer or wholesaler), ON
--    while no sector is known yet (activity unknown; every company made before this file used it).
--    companies.construction_pack_chosen: the owner set it by hand. Until then, every add / removal of
--    a sector (app.admin_add_company_sector, the admin login) re-applies the default (trigger on
--    company_sectors); once chosen, sectors never change it. Back-fill: the default for every company.
-- 2. Turning it off HIDES, it never deletes: no row of any table is touched, and turning it on again
--    shows everything as it was. The switch itself is audited by the companies audit_row trigger (0010).
-- 3. app.construction_pack_codes(): the permission codes of the pack (sites.*, site_requests.draft,
--    attendance.*, tenders.*). While the pack is off, me.permissions leaves them out (the web then hides
--    the tiles, menus and home tiles that need them); the database's own permission checks are NOT
--    changed (the API refuses the pack's ops instead: 403 pack_off, api/src/executor.ts, op list in
--    contract/src/ops/pack.ts).
-- 4. app.construction_pack_on(): the flag of the session's company (false when there is none).
-- 5. app.set_construction_pack(on): OWNER ONLY (forbidden_role otherwise), the contract asks a fresh PIN.
--    NULL -> invalid_event. Marks the value as chosen (sectors stop changing it). Same value again, already
--    chosen -> no change (no audit row). Returns the value in force.
--
-- Error codes: forbidden_role, invalid_event.

ALTER TABLE public.companies ADD COLUMN construction_pack boolean NOT NULL DEFAULT true;
ALTER TABLE public.companies ADD COLUMN construction_pack_chosen boolean NOT NULL DEFAULT false;
GRANT SELECT (construction_pack) ON public.companies TO app_user;

-- The default from the company's sectors (see 1).
CREATE FUNCTION app._construction_pack_default(p_company uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT NOT EXISTS (SELECT 1 FROM public.company_sectors s WHERE s.company_id = p_company)
        OR EXISTS (SELECT 1 FROM public.company_sectors s WHERE s.company_id = p_company AND s.sector IN ('btp', 'amenagement'))
  $$;

UPDATE public.companies c SET construction_pack = app._construction_pack_default(c.id)
 WHERE construction_pack IS DISTINCT FROM app._construction_pack_default(c.id);

-- A sector added or removed: the default again, unless the owner chose (audited by the companies trigger).
CREATE FUNCTION app.tg_company_sectors_pack() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.company_id ELSE NEW.company_id END;
  BEGIN
    UPDATE public.companies SET construction_pack = app._construction_pack_default(c)
     WHERE id = c AND NOT construction_pack_chosen AND construction_pack IS DISTINCT FROM app._construction_pack_default(c);
    RETURN NULL;
  END
  $$;
CREATE TRIGGER company_sectors_pack AFTER INSERT OR DELETE ON public.company_sectors
  FOR EACH ROW EXECUTE FUNCTION app.tg_company_sectors_pack();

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
    UPDATE public.companies SET construction_pack = p_on, construction_pack_chosen = true
     WHERE id = app.current_company_id() AND (construction_pack IS DISTINCT FROM p_on OR NOT construction_pack_chosen);
    RETURN p_on;
  END
  $$;

ALTER FUNCTION app._construction_pack_default(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_company_sectors_pack() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._construction_pack_default(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_company_sectors_pack() FROM PUBLIC;
ALTER FUNCTION app.construction_pack_codes() OWNER TO app_owner;
ALTER FUNCTION app.construction_pack_on() OWNER TO app_owner;
ALTER FUNCTION app.set_construction_pack(boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.construction_pack_codes() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.construction_pack_on() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_construction_pack(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.construction_pack_codes() TO app_user;
GRANT EXECUTE ON FUNCTION app.construction_pack_on() TO app_user;
GRANT EXECUTE ON FUNCTION app.set_construction_pack(boolean) TO app_user;

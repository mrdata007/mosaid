-- 0097: AI knowledge per company (plan docs/superpowers/plans/2026-11-18-plan-sector-ai.md, Task 5).
-- REVIEW STOP: AI path + company data.
--
-- 1. company_sectors: the trade sectors of a company ('btp', 'amenagement', 'negoce', 'fabrication').
--    'commun' is implicit (every company reads the commun pack) and never stored. Written only by
--    the admin login (app.admin_add_company_sector, `npm run set-ai-switch -- --sector`), read by
--    app_user for its own company (the server picks the packs from it).
-- 2. ai_doc_switches: one row per (company, document type): is the AI reading of that document
--    type on, with which model and which pack version. No row = off; a new row is off by default.
--    Ali flips switches, not the company: app.set_ai_doc_switch is NOT granted to app_user (CLI
--    `npm run set-ai-switch`, admin login, like set-plan). Turning a switch on needs a model and a
--    pack version; turning it off keeps the last ones unless new ones are given. set_by is the
--    session user when there is one (NULL from the CLI), set_at the time of the change. sector =
--    the pack the doc type comes from (optional, 'commun' allowed), kept when not given.
-- 3. ai_corrections: what the user fixed on a field the AI read (read_value -> fixed_value, either
--    may be NULL), with the pack version in force. source_ref is free text until 0065 exists (then
--    the inbox item id). sector is copied from the doc type's switch when there is one.
--    app.save_ai_correction and app.recent_ai_corrections need purchase_prices.view (INTERIM rule,
--    security review fix round 1, until phase 1b maps each doc type to its own permission):
--    read_value / fixed_value hold document amounts (supplier documents = purchase prices), and a
--    low-trust role must not plant examples that phase 2 feeds to the AI. Owners pass (they hold
--    every code). Company and user come from the session, never from arguments.
--    app.delete_ai_corrections: owner only; ids of another
--    company (or unknown ids) are simply not deleted, never an error that reveals them; returns
--    the number deleted. app.recent_ai_corrections(doc_type, limit): own company, newest first,
--    limit 1..50 (above 50 -> 50). Phase 2 will order by same supplier / customer first.
-- 4. RLS on the three tables: company_id = app.current_company_id(). app_user has SELECT on
--    company_sectors and ai_doc_switches only; ai_corrections has NO app_user privilege (read
--    through app.recent_ai_corrections; its policy stays as defence in depth). Writes go through
--    the functions above. Audited (audit_row): company_sectors and ai_doc_switches
--    (every change), ai_corrections (deletes).
--
-- Error codes: invalid_input, not_found, not_member, forbidden_role.

CREATE TABLE public.company_sectors (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  sector     text NOT NULL CHECK (sector IN ('btp', 'amenagement', 'negoce', 'fabrication')),
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, sector)
);
ALTER TABLE public.company_sectors OWNER TO app_owner;

CREATE TABLE public.ai_doc_switches (
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  sector       text CHECK (sector IN ('commun', 'btp', 'amenagement', 'negoce', 'fabrication')),
  doc_type     text NOT NULL CHECK (doc_type ~ '^[a-z][a-z0-9_]{0,63}$'),
  enabled      boolean NOT NULL DEFAULT false,
  model        text CHECK (model IS NULL OR length(model) BETWEEN 1 AND 100),
  pack_version text CHECK (pack_version IS NULL OR length(pack_version) BETWEEN 1 AND 32),
  set_by       uuid REFERENCES public.users (id),
  set_at       timestamptz,
  PRIMARY KEY (company_id, doc_type),
  CHECK (NOT enabled OR (model IS NOT NULL AND pack_version IS NOT NULL))
);
ALTER TABLE public.ai_doc_switches OWNER TO app_owner;

CREATE TABLE public.ai_corrections (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  sector       text CHECK (sector IN ('commun', 'btp', 'amenagement', 'negoce', 'fabrication')),
  doc_type     text NOT NULL CHECK (doc_type ~ '^[a-z][a-z0-9_]{0,63}$'),
  source_ref   text NOT NULL CHECK (length(btrim(source_ref)) BETWEEN 1 AND 200),
  field_key    text NOT NULL CHECK (length(btrim(field_key)) BETWEEN 1 AND 128),
  read_value   text CHECK (read_value IS NULL OR length(read_value) <= 2000),
  fixed_value  text CHECK (fixed_value IS NULL OR length(fixed_value) <= 2000),
  pack_version text NOT NULL CHECK (length(btrim(pack_version)) BETWEEN 1 AND 32),
  fixed_by     uuid NOT NULL REFERENCES public.users (id),
  fixed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_corrections_recent_idx ON public.ai_corrections (company_id, doc_type, fixed_at DESC);
ALTER TABLE public.ai_corrections OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- Row security and grants
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.company_sectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_doc_switches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_corrections ENABLE ROW LEVEL SECURITY;

CREATE POLICY company_sectors_select ON public.company_sectors FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY ai_doc_switches_select ON public.ai_doc_switches FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY ai_corrections_select ON public.ai_corrections FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));

REVOKE ALL ON public.company_sectors, public.ai_doc_switches, public.ai_corrections FROM PUBLIC;
GRANT SELECT ON public.company_sectors, public.ai_doc_switches TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.company_sectors
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('sector');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.ai_doc_switches
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('doc_type');
CREATE TRIGGER audit_row AFTER DELETE ON public.ai_corrections
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- Admin functions (CLI only: not granted to app_user)
-- ---------------------------------------------------------------------------------------------

-- Adds a sector to a company (idempotent). 'commun' or an unknown code -> invalid_input; unknown
-- company -> not_found.
CREATE FUNCTION app.admin_add_company_sector(p_company_id uuid, p_sector text) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_sector IS NULL OR p_sector NOT IN ('btp', 'amenagement', 'negoce', 'fabrication') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.company_sectors (company_id, sector) VALUES (p_company_id, p_sector)
      ON CONFLICT (company_id, sector) DO NOTHING;
  END
  $$;

-- Turns the AI reading of one document type on or off for a company. See the header (2).
CREATE FUNCTION app.set_ai_doc_switch(p_company_id uuid, p_doc_type text, p_enabled boolean, p_model text,
                                      p_pack_version text, p_sector text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_old public.ai_doc_switches%ROWTYPE;
    v_model text := nullif(btrim(p_model), '');
    v_pack text := nullif(btrim(p_pack_version), '');
  BEGIN
    IF p_doc_type IS NULL OR p_doc_type !~ '^[a-z][a-z0-9_]{0,63}$' OR p_enabled IS NULL
       OR (p_sector IS NOT NULL AND p_sector NOT IN ('commun', 'btp', 'amenagement', 'negoce', 'fabrication'))
       OR length(v_model) > 100 OR length(v_pack) > 32 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO v_old FROM public.ai_doc_switches s
     WHERE s.company_id = p_company_id AND s.doc_type = p_doc_type FOR UPDATE;
    v_model := coalesce(v_model, v_old.model);
    v_pack := coalesce(v_pack, v_old.pack_version);
    IF p_enabled AND (v_model IS NULL OR v_pack IS NULL) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO public.ai_doc_switches (company_id, sector, doc_type, enabled, model, pack_version, set_by, set_at)
    VALUES (p_company_id, coalesce(p_sector, v_old.sector), p_doc_type, p_enabled, v_model, v_pack, app.current_user_id(), now())
    ON CONFLICT (company_id, doc_type) DO UPDATE
      SET sector = EXCLUDED.sector, enabled = EXCLUDED.enabled, model = EXCLUDED.model,
          pack_version = EXCLUDED.pack_version, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- App functions
-- ---------------------------------------------------------------------------------------------

-- purchase_prices.view (interim). Returns the new correction's id. See the header (3).
CREATE FUNCTION app.save_ai_correction(p_doc_type text, p_source_ref text, p_field_key text, p_read_value text,
                                       p_fixed_value text, p_pack_version text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('purchase_prices.view');
    v_company := app.current_company_id();
    IF p_doc_type IS NULL OR p_doc_type !~ '^[a-z][a-z0-9_]{0,63}$'
       OR coalesce(length(btrim(p_source_ref)), 0) NOT BETWEEN 1 AND 200
       OR coalesce(length(btrim(p_field_key)), 0) NOT BETWEEN 1 AND 128
       OR coalesce(length(btrim(p_pack_version)), 0) NOT BETWEEN 1 AND 32
       OR length(p_read_value) > 2000 OR length(p_fixed_value) > 2000 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO public.ai_corrections (company_id, sector, doc_type, source_ref, field_key, read_value, fixed_value,
                                       pack_version, fixed_by)
    VALUES (v_company,
            (SELECT s.sector FROM public.ai_doc_switches s WHERE s.company_id = v_company AND s.doc_type = p_doc_type),
            p_doc_type, btrim(p_source_ref), btrim(p_field_key), p_read_value, p_fixed_value, btrim(p_pack_version),
            app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Owner only. Returns how many were deleted (ids not of the caller's company count as not found).
CREATE FUNCTION app.delete_ai_corrections(p_ids uuid[]) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    v_n integer;
  BEGIN
    DELETE FROM public.ai_corrections x WHERE x.company_id = v_company AND x.id = ANY (coalesce(p_ids, '{}'));
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
  END
  $$;

-- purchase_prices.view (interim). The company's latest corrections of one doc type, newest first;
-- limit 1..50; NULL / empty doc_type -> invalid_input.
CREATE FUNCTION app.recent_ai_corrections(p_doc_type text, p_limit integer) RETURNS SETOF public.ai_corrections
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('purchase_prices.view');
    v_company := app.current_company_id();
    IF p_limit IS NULL OR p_limit < 1 OR coalesce(btrim(p_doc_type), '') = '' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT x.* FROM public.ai_corrections x
       WHERE x.company_id = v_company AND x.doc_type = p_doc_type
       ORDER BY x.fixed_at DESC, x.id DESC
       LIMIT least(p_limit, 50);
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.admin_add_company_sector(uuid,text)',
    'app.set_ai_doc_switch(uuid,text,boolean,text,text,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.save_ai_correction(text,text,text,text,text,text)',
    'app.delete_ai_corrections(uuid[])',
    'app.recent_ai_corrections(text,integer)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

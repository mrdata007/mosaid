-- 0207: Mosaid staff back office, company writes — plan, construction pack, sector, AI switch, AI
-- budget, storage quota.
-- Plan: docs/superpowers/plans/2026-11-20-admin-dashboard.md §3 D1-bis / D3 / D6, §4 0207, slice A5
-- (REVIEW STOP: writes).
--
-- Every function here (EXECUTE: app_staff) follows the same steps, in ONE transaction:
--   1. staff._require(token_hash, 'exploitation')  -- session, idle, role (first statement);
--   2. staff._event_begin(event, kind, hash, staff) -- replay: the same event with the same content
--      answers the first result and changes nothing; other content -> invalid_event;
--   3. the change, through the EXISTING admin function (the rules stay in one place):
--        set_plan_once            -> app.admin_set_plan (note = the reason)
--        add_sector_once          -> app.admin_add_company_sector
--        set_ai_switch_once       -> app.set_ai_doc_switch
--        set_ai_budget_once       -> app.admin_set_ai_budget
--        set_storage_quota_once   -> app.admin_set_storage_quota
--        set_construction_pack_once: no admin function exists (app.set_construction_pack is the
--          owner's, inside his session): the same flag, companies.construction_pack, set directly.
--          Off HIDES, never deletes (0175); the companies audit_row trigger records it as before.
--   4. staff._audit(...) with before / after: no journal row = no change (a refused reason, 10-500
--      characters, rolls the change back);
--   5. staff._event_done(...).
-- D1-bis: no step-up, no code; a written reason on every write.
--
-- Roles: exploitation for everything, EXCEPT these plan moves (admin, checked after the company row is
-- locked FOR UPDATE): TO or FROM 'locked' (suspend / unsuspend), and any move that LEAVES 'active'
-- (active -> trial puts a paying company on a countdown to read-only / blocked: a delayed suspension;
-- decided by the lead and Ali after QA STOP 2 F2). Exploitation keeps: extend a trial (trial -> trial)
-- and trial -> active.
-- AI switch: a Marches document type (doc_type 'marches_*', 0141) is refused with a model the
-- database cannot price (app._ai_price -> invalid_input), as the CLI does: otherwise every run fails
-- later. The model checked is the one in force after the change (given now, or kept from before).
--
-- Construction pack (CLAUDE.md): this is not an op and adds no permission code, Checker subject or
-- chatter record type: contract/src/ops/pack.ts and app.construction_pack_codes() are untouched.
--
-- Tables written (all RLS not forced; the definer owner app_owner owns them): companies,
-- company_plan_events, company_sectors, ai_doc_switches, ai_budgets, company_storage; staff.audit_log,
-- staff.admin_events. No table, no column, no grant on a table is added.

-- ---------------------------------------------------------------------------------------------
-- 1. Plan (trial / active / locked)
-- ---------------------------------------------------------------------------------------------

-- trial: a new trial ending Casablanca-today + p_trial_days (1-365, default 30); active / locked:
-- p_trial_days must be NULL (app.admin_set_plan's rules). To or from 'locked', or leaving 'active': admin.
--
-- Plan events are read newest first by their time (staff.company_get, 0206); now() is the transaction
-- START, so of two writes on the same company (the second waits on FOR UPDATE) the later one could
-- show first. The column default becomes clock_timestamp(): the moment the row is written (QA STOP 2
-- F3). Only the default changes; no row, no other column.
ALTER TABLE public.company_plan_events ALTER COLUMN at SET DEFAULT clock_timestamp();
CREATE FUNCTION staff.set_plan_once(p_token_hash text, p_event uuid, p_company uuid, p_state text, p_trial_days integer, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'state', p_state, 'trialDays', p_trial_days, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    v_end date;
  BEGIN
    r := staff._event_begin(p_event, 'set_plan', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_state IS NULL OR p_state NOT IN ('trial', 'active', 'locked') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_state = 'locked' OR c.plan_state = 'locked' OR (c.plan_state = 'active' AND p_state <> 'active') THEN
      PERFORM staff._require(p_token_hash, 'admin');
    END IF;
    -- the note is cut to its 500-character column; a reason that long is refused by staff._audit anyway
    v_end := app.admin_set_plan(p_company, p_state, p_trial_days, left(coalesce(staff._clean_reason(p_reason), ''), 500));
    PERFORM staff._audit('staff', v, 'company.set_plan', p_company, NULL, p_reason,
                         jsonb_build_object('planState', c.plan_state::text, 'trialEndsOn', c.trial_ends_on),
                         jsonb_build_object('planState', p_state, 'trialEndsOn', v_end), p_event);
    r := jsonb_build_object('companyId', p_company, 'planState', p_state, 'trialEndsOn', v_end);
    RETURN staff._event_done(p_event, 'set_plan', h, v, r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Construction pack (hides, never deletes)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff.set_construction_pack_once(p_token_hash text, p_event uuid, p_company uuid, p_on boolean, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'on', p_on, 'reason', p_reason)::text);
    r jsonb;
    was boolean;
  BEGIN
    r := staff._event_begin(p_event, 'set_construction_pack', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT x.construction_pack INTO was FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.companies x SET construction_pack = p_on WHERE x.id = p_company AND x.construction_pack IS DISTINCT FROM p_on;
    PERFORM staff._audit('staff', v, 'company.set_construction_pack', p_company, NULL, p_reason,
                         jsonb_build_object('constructionPack', was), jsonb_build_object('constructionPack', p_on), p_event);
    r := jsonb_build_object('companyId', p_company, 'constructionPack', p_on);
    RETURN staff._event_done(p_event, 'set_construction_pack', h, v, r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Sector (adds one; 'commun' is implicit and refused, as the CLI)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff._sectors(p_company uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT coalesce((SELECT jsonb_agg(s.sector ORDER BY s.sector) FROM public.company_sectors s WHERE s.company_id = p_company), '[]'::jsonb)
  $$;

CREATE FUNCTION staff.add_sector_once(p_token_hash text, p_event uuid, p_company uuid, p_sector text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'sector', p_sector, 'reason', p_reason)::text);
    r jsonb;
    before jsonb;
    after jsonb;
  BEGIN
    r := staff._event_begin(p_event, 'add_sector', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM 1 FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    before := staff._sectors(p_company);
    PERFORM app.admin_add_company_sector(p_company, p_sector);
    after := staff._sectors(p_company);
    PERFORM staff._audit('staff', v, 'company.add_sector', p_company, p_sector, p_reason,
                         jsonb_build_object('sectors', before), jsonb_build_object('sectors', after), p_event);
    r := jsonb_build_object('companyId', p_company, 'sectors', after);
    RETURN staff._event_done(p_event, 'add_sector', h, v, r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. AI: one document type's switch, the monthly budget
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff._ai_switch(p_company uuid, p_doc_type text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT jsonb_build_object('enabled', s.enabled, 'model', s.model, 'packVersion', s.pack_version, 'sector', s.sector)
      FROM public.ai_doc_switches s WHERE s.company_id = p_company AND s.doc_type = p_doc_type
  $$;

-- On needs a model and a pack version (given now, or kept from before); off keeps the last ones
-- unless new ones are given (app.set_ai_doc_switch's rules). Marches doc types: a priced model only.
CREATE FUNCTION staff.set_ai_switch_once(p_token_hash text, p_event uuid, p_company uuid, p_doc_type text, p_enabled boolean,
                                         p_model text, p_pack_version text, p_doc_sector text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'docType', p_doc_type, 'enabled', p_enabled, 'model', p_model,
                                               'packVersion', p_pack_version, 'docSector', p_doc_sector, 'reason', p_reason)::text);
    r jsonb;
    before jsonb;
    after jsonb;
    m text;
  BEGIN
    r := staff._event_begin(p_event, 'set_ai_switch', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_doc_type IS NULL OR p_enabled IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM 1 FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    before := staff._ai_switch(p_company, p_doc_type);
    m := coalesce(nullif(btrim(p_model), ''), before->>'model');
    IF p_doc_type LIKE 'marches\_%' AND (p_enabled OR nullif(btrim(p_model), '') IS NOT NULL) THEN
      -- an unknown model raises invalid_input (one price list: app._ai_price, 0140)
      PERFORM app._ai_price(m, 0);
    END IF;
    PERFORM app.set_ai_doc_switch(p_company, p_doc_type, p_enabled, p_model, p_pack_version, p_doc_sector);
    after := staff._ai_switch(p_company, p_doc_type);
    PERFORM staff._audit('staff', v, 'company.set_ai_switch', p_company, p_doc_type, p_reason, before, after, p_event);
    r := jsonb_build_object('companyId', p_company, 'docType', p_doc_type) || after;
    RETURN staff._event_done(p_event, 'set_ai_switch', h, v, r);
  END
  $$;

-- NULL limit = back to the default (10 USD, 0140). micro-USD, 0 .. 1 000 000 000 000.
CREATE FUNCTION staff.set_ai_budget_once(p_token_hash text, p_event uuid, p_company uuid, p_limit_micro_usd bigint, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'limitMicroUsd', p_limit_micro_usd, 'reason', p_reason)::text);
    r jsonb;
    before bigint;
  BEGIN
    r := staff._event_begin(p_event, 'set_ai_budget', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM 1 FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    before := app._ai_limit(p_company);
    PERFORM app.admin_set_ai_budget(p_company, p_limit_micro_usd);
    PERFORM staff._audit('staff', v, 'company.set_ai_budget', p_company, NULL, p_reason,
                         jsonb_build_object('limitMicroUsd', before),
                         jsonb_build_object('limitMicroUsd', app._ai_limit(p_company), 'default', p_limit_micro_usd IS NULL), p_event);
    r := jsonb_build_object('companyId', p_company, 'limitMicroUsd', app._ai_limit(p_company));
    RETURN staff._event_done(p_event, 'set_ai_budget', h, v, r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Storage quota (bytes)
-- ---------------------------------------------------------------------------------------------

-- 0 .. 1 TB (1 099 511 627 776 bytes), the API's cap, checked here too (QA STOP 2 F4).
CREATE FUNCTION staff.set_storage_quota_once(p_token_hash text, p_event uuid, p_company uuid, p_quota_bytes bigint, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'quotaBytes', p_quota_bytes, 'reason', p_reason)::text);
    r jsonb;
    before bigint;
  BEGIN
    r := staff._event_begin(p_event, 'set_storage_quota', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_quota_bytes IS NULL OR p_quota_bytes < 0 OR p_quota_bytes > 1099511627776 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM 1 FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    before := coalesce((SELECT st.quota_bytes FROM public.company_storage st WHERE st.company_id = p_company), 1073741824);
    PERFORM app.admin_set_storage_quota(p_company, p_quota_bytes);
    PERFORM staff._audit('staff', v, 'company.set_storage_quota', p_company, NULL, p_reason,
                         jsonb_build_object('quotaBytes', before), jsonb_build_object('quotaBytes', p_quota_bytes), p_event);
    r := jsonb_build_object('companyId', p_company, 'quotaBytes', p_quota_bytes);
    RETURN staff._event_done(p_event, 'set_storage_quota', h, v, r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'staff' LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION staff.set_plan_once(text, uuid, uuid, text, integer, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.set_construction_pack_once(text, uuid, uuid, boolean, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.add_sector_once(text, uuid, uuid, text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.set_ai_switch_once(text, uuid, uuid, text, boolean, text, text, text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.set_ai_budget_once(text, uuid, uuid, bigint, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.set_storage_quota_once(text, uuid, uuid, bigint, text) TO app_staff;

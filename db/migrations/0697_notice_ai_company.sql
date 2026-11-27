-- 0697: the company side of the tender agent V1 (spec §3b, §6, §7; audit B3). REVIEW STOP: the switch rule
-- (off by default, test companies first) lives HERE so the CLI and the admin dashboard cannot pass it.
--
-- 1. app.set_ai_doc_switch (0097) gains p_real_company and p_note. For the tender agent's doc types only
--    (marches_veille; V2: marches_chiffrage, marches_resultat), turning a switch ON for a company that is NOT in
--    app.test_companies needs p_real_company = true and a note of at least 10 characters (the staff-journal note
--    the caller writes), else forbidden_role. A switch already on stays valid (changing its model is not turning
--    it on); turning off is always allowed; other doc types are untouched. staff.set_ai_switch_once (0207) gains
--    p_real_company and passes its reason (the journal note) as the note. The old signatures are dropped.
-- 2. tender_reco_profiles.trades ("Vos métiers"): trade codes of the closed list, <= 20. Read with
--    app.reco_profile_trades(); written with app.marches_reco_profile_save (the 0180 save + the trades, one call).
-- 3. tender_notice_ai_reports (company wall, RLS): one row per (company, notice, person, item), a reason CODE
--    (mauvais_metier, exigence_fausse, mauvais_lot, autre), no free text. Audited. Never read by the shared reader.
-- 4. Reads for the company (tenders.view): app.notice_ai_get(notice) = the reading as the notice_ai.get op prints
--    it, NULL while the company's switch marches_veille is off; app.notice_ai_report(notice, item key, reason).
--    app._marches_veille_on(company) is the one gate (also used by the 0698 score).

-- ---------------------------------------------------------------------------------------------
-- 1. The switch rule
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION app.set_ai_doc_switch(uuid, text, boolean, text, text, text);
CREATE FUNCTION app.set_ai_doc_switch(p_company_id uuid, p_doc_type text, p_enabled boolean, p_model text,
                                      p_pack_version text, p_sector text DEFAULT NULL,
                                      p_real_company boolean DEFAULT false, p_note text DEFAULT NULL) RETURNS void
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
    -- 0697: the tender agent's doc types go to test companies first; a real company needs the flag and a note.
    IF p_doc_type IN ('marches_veille', 'marches_chiffrage', 'marches_resultat') AND p_enabled AND v_old.enabled IS NOT TRUE
       AND NOT EXISTS (SELECT 1 FROM app.test_companies t WHERE t.company_id = p_company_id)
       AND (p_real_company IS NOT TRUE OR coalesce(length(btrim(p_note)), 0) < 10) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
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
ALTER FUNCTION app.set_ai_doc_switch(uuid, text, boolean, text, text, text, boolean, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_ai_doc_switch(uuid, text, boolean, text, text, text, boolean, text) FROM PUBLIC;

-- Restated from 0207 with p_real_company (the reason is the journal note, 10-500 characters already).
DROP FUNCTION staff.set_ai_switch_once(text, uuid, uuid, text, boolean, text, text, text, text);
CREATE FUNCTION staff.set_ai_switch_once(p_token_hash text, p_event uuid, p_company uuid, p_doc_type text, p_enabled boolean,
                                         p_model text, p_pack_version text, p_doc_sector text, p_reason text,
                                         p_real_company boolean) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'docType', p_doc_type, 'enabled', p_enabled, 'model', p_model,
                                               'packVersion', p_pack_version, 'docSector', p_doc_sector, 'reason', p_reason,
                                               'realCompany', p_real_company)::text);
    r jsonb;
    before jsonb;
    after jsonb;
    m text;
  BEGIN
    r := staff._event_begin(p_event, 'set_ai_switch', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_doc_type IS NULL OR p_enabled IS NULL OR p_real_company IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM 1 FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    before := staff._ai_switch(p_company, p_doc_type);
    m := coalesce(nullif(btrim(p_model), ''), before->>'model');
    IF p_doc_type LIKE 'marches\_%' AND (p_enabled OR nullif(btrim(p_model), '') IS NOT NULL) THEN
      -- an unknown model raises invalid_input (one price list: app._ai_price, 0140)
      PERFORM app._ai_price(m, 0);
    END IF;
    PERFORM app.set_ai_doc_switch(p_company, p_doc_type, p_enabled, p_model, p_pack_version, p_doc_sector, p_real_company, p_reason);
    after := staff._ai_switch(p_company, p_doc_type);
    PERFORM staff._audit('staff', v, 'company.set_ai_switch', p_company, p_doc_type, p_reason, before,
                         after || jsonb_build_object('realCompany', p_real_company), p_event);
    r := jsonb_build_object('companyId', p_company, 'docType', p_doc_type) || after;
    RETURN staff._event_done(p_event, 'set_ai_switch', h, v, r);
  END
  $$;
ALTER FUNCTION staff.set_ai_switch_once(text, uuid, uuid, text, boolean, text, text, text, text, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.set_ai_switch_once(text, uuid, uuid, text, boolean, text, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.set_ai_switch_once(text, uuid, uuid, text, boolean, text, text, text, text, boolean) TO app_staff;

-- The one gate of every AI output a company sees (score lift, aiRead, digest, notice_ai.get / report).
CREATE FUNCTION app._marches_veille_on(p_company uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT s.enabled FROM public.ai_doc_switches s WHERE s.company_id = p_company AND s.doc_type = 'marches_veille'), false)
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Vos métiers
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.tender_reco_profiles
  ADD COLUMN trades text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(trades) <= 20 AND trades <@ app._notice_trade_codes());

-- tenders.view. The company's trades (profile order), [] without a profile.
CREATE FUNCTION app.reco_profile_trades() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tenders.view');
    RETURN coalesce((SELECT to_jsonb(p.trades) FROM public.tender_reco_profiles p WHERE p.company_id = app.current_company_id()), '[]'::jsonb);
  END
  $$;

-- tenders.manage. The 0180 save (app.reco_profile_save, same rules) plus the trades: key 'trades' optional (absent
-- = keep the stored list). Changed trades with an old rev -> stale; the rev moves by one when only the trades change.
CREATE FUNCTION app.marches_reco_profile_save(p_fields jsonb, p_expected_rev integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_trades text[];
    v_old_trades text[];
    v_old_rev integer;
    v_rev integer;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_fields ? 'trades' THEN
      IF jsonb_typeof(p_fields -> 'trades') <> 'array' OR jsonb_array_length(p_fields -> 'trades') > 20
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_fields -> 'trades') y (e)
                     WHERE jsonb_typeof(y.e) <> 'string' OR NOT (y.e #>> '{}' = ANY (app._notice_trade_codes()))) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- stored in the list's order, each code once
      v_trades := ARRAY(SELECT u.x FROM unnest(app._notice_trade_codes()) WITH ORDINALITY u (x, i)
                         WHERE u.x IN (SELECT jsonb_array_elements_text(p_fields -> 'trades')) ORDER BY u.i);
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text || ':reco_profile', 180));
    SELECT p.trades, p.rev INTO v_old_trades, v_old_rev FROM public.tender_reco_profiles p WHERE p.company_id = c FOR UPDATE;
    v_rev := app.reco_profile_save(p_fields - 'trades', p_expected_rev);
    IF v_trades IS NOT NULL AND v_trades IS DISTINCT FROM coalesce(v_old_trades, '{}'::text[]) THEN
      IF v_rev = coalesce(v_old_rev, 0) THEN
        -- only the trades change: the rev read must be the stored one
        IF p_expected_rev <> v_rev THEN
          RAISE EXCEPTION 'stale';
        END IF;
        v_rev := v_rev + 1;
      END IF;
      UPDATE public.tender_reco_profiles SET trades = v_trades, rev = v_rev, updated_by = app.current_user_id(), updated_at = now()
       WHERE company_id = c;
    END IF;
    RETURN v_rev;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Reports
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.tender_notice_ai_reports (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  notice_id  uuid NOT NULL REFERENCES public.tender_notices (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES public.users (id),
  item_key   text NOT NULL CHECK (item_key ~ '^(trade|req):[a-z][a-z_]{1,39}:(-|[0-9]{1,3})$'),
  reason     text NOT NULL CHECK (reason IN ('mauvais_metier', 'exigence_fausse', 'mauvais_lot', 'autre')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, notice_id, user_id, item_key)
);
CREATE INDEX tender_notice_ai_reports_notice_idx ON public.tender_notice_ai_reports (notice_id);
ALTER TABLE public.tender_notice_ai_reports OWNER TO app_owner;
ALTER TABLE public.tender_notice_ai_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY tender_notice_ai_reports_select ON public.tender_notice_ai_reports FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.tender_notice_ai_reports FROM PUBLIC;
-- the company's own reports only (codes, no text); written through app.notice_ai_report only
GRANT SELECT ON public.tender_notice_ai_reports TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.tender_notice_ai_reports
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('notice_id', 'item_key');

-- ---------------------------------------------------------------------------------------------
-- 4. The company's reads and the report
-- ---------------------------------------------------------------------------------------------

-- Internal: the stored reading of a notice for its CURRENT text (the source hash), or no row.
CREATE FUNCTION app._notice_ai_current(p_notice uuid) RETURNS SETOF public.tender_notice_ai
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT a.* FROM public.tender_notice_ai a
     WHERE a.notice_id = p_notice AND a.source_sha256 = app._notice_ai_sha(app._notice_ai_source(p_notice))
     ORDER BY a.read_at DESC LIMIT 1
  $$;

-- tenders.view. The notice_ai.get output (NULL while marches_veille is off). Unknown notice -> not_found.
CREATE FUNCTION app.notice_ai_get(p_notice uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    a public.tender_notice_ai%ROWTYPE;
    v_reread timestamptz;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    SELECT n.reread_at INTO v_reread FROM public.tender_notices n WHERE n.id = p_notice;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._marches_veille_on(c) THEN
      RETURN NULL;
    END IF;
    SELECT * INTO a FROM app._notice_ai_current(p_notice);
    RETURN jsonb_build_object(
      'status', CASE WHEN a.id IS NULL OR a.status = 'echec' THEN 'pas_lu' ELSE a.status END,
      'readAtLocal', CASE WHEN a.id IS NOT NULL AND a.status <> 'echec' THEN app.casablanca_local(a.read_at) END,
      'rereadAtLocal', app.casablanca_local(v_reread),
      'items', CASE WHEN a.status IN ('lu', 'tronque') THEN
                 (SELECT coalesce(jsonb_agg(jsonb_build_object(
                           'key', (i.e ->> 'kind') || ':' || (i.e ->> 'code') || ':' || coalesce(i.e ->> 'lotNo', '-'),
                           'kind', i.e ->> 'kind', 'code', i.e ->> 'code', 'lotNo', (i.e -> 'lotNo'), 'field', i.e ->> 'field',
                           'span', i.e ->> 'span') ORDER BY i.n), '[]'::jsonb)
                    FROM jsonb_array_elements(a.items) WITH ORDINALITY i (e, n))
               ELSE '[]'::jsonb END,
      'myReports', (SELECT coalesce(jsonb_agg(jsonb_build_object('key', r.item_key, 'reason', r.reason) ORDER BY r.item_key), '[]'::jsonb)
                      FROM public.tender_notice_ai_reports r
                     WHERE r.company_id = c AND r.notice_id = p_notice AND r.user_id = app.current_user_id()));
  END
  $$;

-- tenders.view. One report (upsert: the last reason wins). Switch off / unknown notice -> not_found; an item not in
-- the current reading or a bad reason -> invalid_event.
CREATE FUNCTION app.notice_ai_report(p_notice uuid, p_item_key text, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    a public.tender_notice_ai%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.tender_notices n WHERE n.id = p_notice) OR NOT app._marches_veille_on(c) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR p_reason NOT IN ('mauvais_metier', 'exigence_fausse', 'mauvais_lot', 'autre')
       OR p_item_key IS NULL OR p_item_key !~ '^(trade|req):[a-z][a-z_]{1,39}:(-|[0-9]{1,3})$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO a FROM app._notice_ai_current(p_notice);
    IF a.id IS NULL OR a.status NOT IN ('lu', 'tronque')
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(a.items) i (e)
                       WHERE (i.e ->> 'kind') || ':' || (i.e ->> 'code') || ':' || coalesce(i.e ->> 'lotNo', '-') = p_item_key) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.tender_notice_ai_reports (company_id, notice_id, user_id, item_key, reason)
    VALUES (c, p_notice, app.current_user_id(), p_item_key, p_reason)
    ON CONFLICT (company_id, notice_id, user_id, item_key) DO UPDATE SET reason = EXCLUDED.reason, created_at = now()
      WHERE public.tender_notice_ai_reports.reason IS DISTINCT FROM EXCLUDED.reason;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app._marches_veille_on(uuid)', 'app.reco_profile_trades()', 'app.marches_reco_profile_save(jsonb,integer)',
                           'app._notice_ai_current(uuid)', 'app.notice_ai_get(uuid)', 'app.notice_ai_report(uuid,text,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['app.reco_profile_trades()', 'app.marches_reco_profile_save(jsonb,integer)', 'app.notice_ai_get(uuid)',
                           'app.notice_ai_report(uuid,text,text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;

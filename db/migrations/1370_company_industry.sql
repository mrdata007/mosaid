-- 1370: the owner's industry ("Votre métier"), asked first in Premiers pas. AFTER THE RELEASE (freeze): not merged, not deployed.
--
-- Why a new table and not company_sectors: company_sectors is set by staff only and it DRIVES things (AI knowledge
-- packs 0097, construction-pack gating 0175, Marchés reco 0180). The industry is what the OWNER says the company does.
-- It never writes company_sectors, ai_doc_switches, companies.construction_pack or the plan; nothing here unlocks a pack.
--
-- 1. public.company_industries (company_id, industry, is_primary, detail): many rows per company, at most one primary
--    (partial unique index). detail (<= 80) only on 'autre'. RLS enabled (NOT forced: staff.company_get, a definer
--    owned by app_owner, must read it, rule D3 of 0206). Like company_sectors (0097): app_user has SELECT on its own
--    company's rows (policy company_id = current company, so the Calculateur de devis can read it directly), no write
--    grant: the only way to write is app.company_set_industry. Audited (app.audit_row, keyed by industry).
-- 2. app.company_set_industry(p jsonb): needs company.edit (the owner holds every code). Replaces the whole choice:
--    {industries: [codes], primary: code, detail: text|null}. [] clears it.
-- 3. app.company_industry_get(): any member of the company (later consumers: devis template order, day-3 tips email,
--    Mosaid IA). When nothing is chosen yet and the company came from a converted demo request, `suggested` carries
--    the request's trade mapped to an industry (only for company.edit; the owner confirms, nothing is stored).
-- 4. Premiers pas: a first step 'industry' (state open / later / done; done = a choice exists), flag
--    app.onboarding_flags.industry_later, onboarding_set_later accepts 'industry'. onboarding_status and
--    onboarding_set_later restated from 0531 with that one addition.
-- 5. staff.company_get restated from 0423: + 'industries' (codes and primary only; the free text is not shown).
--
-- Error codes: invalid_event (bad payload), forbidden_role, not_member.

CREATE TABLE public.company_industries (
  company_id uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  industry   text NOT NULL CHECK (industry IN (
    'negoce_distribution', 'btp_gros_oeuvre', 'btp_second_oeuvre', 'charpente_metallique', 'menuiserie', 'peinture',
    'atelier_fabrication', 'transport_logistique', 'services', 'agroalimentaire', 'commerce_detail', 'autre')),
  is_primary boolean NOT NULL DEFAULT false,
  detail     text CHECK (detail IS NULL OR (industry = 'autre' AND char_length(detail) BETWEEN 1 AND 80
                                  AND detail !~ U&'[\0001-\001F\007F-\009F\200B-\200F\202A-\202E\2066-\2069\FEFF]')),
  PRIMARY KEY (company_id, industry)
);
CREATE UNIQUE INDEX company_industries_one_primary ON public.company_industries (company_id) WHERE is_primary;
ALTER TABLE public.company_industries OWNER TO app_owner;
ALTER TABLE public.company_industries ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_industries_select ON public.company_industries FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.company_industries FROM PUBLIC, app_user;
GRANT SELECT ON public.company_industries TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.company_industries
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('industry');

ALTER TABLE app.onboarding_flags ADD COLUMN industry_later boolean NOT NULL DEFAULT false;

CREATE FUNCTION app.company_industry_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    codes jsonb;
    prim text;
    det text;
    trade text;
    suggested text;
  BEGIN
    IF c IS NULL THEN RAISE EXCEPTION 'not_member'; END IF;
    SELECT coalesce(jsonb_agg(i.industry ORDER BY i.is_primary DESC, i.industry), '[]'::jsonb),
           max(i.industry) FILTER (WHERE i.is_primary),
           max(i.detail)
      INTO codes, prim, det
      FROM public.company_industries i WHERE i.company_id = c;
    IF jsonb_array_length(codes) = 0 AND app.has_permission('company.edit') THEN
      SELECT d.trade INTO trade FROM public.demo_requests d
       WHERE d.company_id = c AND d.status = 'converted'
       ORDER BY d.status_at DESC NULLS LAST LIMIT 1;
      suggested := CASE trade WHEN 'negoce' THEN 'negoce_distribution' WHEN 'btp' THEN 'btp_gros_oeuvre'
                              WHEN 'atelier' THEN 'atelier_fabrication' WHEN 'services' THEN 'services' END;
    END IF;
    RETURN jsonb_build_object('industries', codes, 'primary', prim, 'detail', det, 'suggested', suggested);
  END
  $$;

CREATE FUNCTION app.company_set_industry(p jsonb) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    c uuid;
    codes text[];
    prim text;
    det text;
    allowed constant text[] := ARRAY['negoce_distribution', 'btp_gros_oeuvre', 'btp_second_oeuvre', 'charpente_metallique',
      'menuiserie', 'peinture', 'atelier_fabrication', 'transport_logistique', 'services', 'agroalimentaire',
      'commerce_detail', 'autre'];
  BEGIN
    PERFORM app.require_permission('company.edit');
    c := app.current_company_id();

    IF p IS NULL OR jsonb_typeof(p) <> 'object'
       OR p - ARRAY['industries', 'primary', 'detail'] <> '{}'::jsonb
       OR jsonb_typeof(p -> 'industries') IS DISTINCT FROM 'array'
       OR jsonb_typeof(coalesce(p -> 'primary', 'null'::jsonb)) NOT IN ('string', 'null')
       OR jsonb_typeof(coalesce(p -> 'detail', 'null'::jsonb)) NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p -> 'industries') e WHERE jsonb_typeof(e) <> 'string') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT coalesce(array_agg(DISTINCT e #>> '{}'), ARRAY[]::text[]) INTO codes FROM jsonb_array_elements(p -> 'industries') e;
    IF cardinality(codes) <> jsonb_array_length(p -> 'industries') OR NOT (codes <@ allowed) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    prim := p ->> 'primary';
    IF cardinality(codes) = 0 THEN
      IF prim IS NOT NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    ELSE
      IF prim IS NULL AND cardinality(codes) = 1 THEN prim := codes[1]; END IF;
      IF prim IS NULL OR NOT (prim = ANY (codes)) THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;

    det := nullif(btrim(p ->> 'detail'), '');
    IF det IS NOT NULL THEN
      IF NOT ('autre' = ANY (codes)) OR char_length(det) > 80 OR det ~ U&'[\0001-\001F\007F-\009F\200B-\200F\202A-\202E\2066-\2069\FEFF]' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;

    DELETE FROM public.company_industries WHERE company_id = c AND NOT (industry = ANY (codes));
    UPDATE public.company_industries SET is_primary = false
     WHERE company_id = c AND is_primary AND industry IS DISTINCT FROM prim;
    INSERT INTO public.company_industries AS i (company_id, industry, is_primary, detail)
      SELECT c, x, x = prim, CASE WHEN x = 'autre' THEN det END FROM unnest(codes) x
    ON CONFLICT (company_id, industry) DO UPDATE SET is_primary = excluded.is_primary, detail = excluded.detail;
    RETURN true;
  END
  $$;

ALTER FUNCTION app.company_industry_get() OWNER TO app_owner;
ALTER FUNCTION app.company_set_industry(jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.company_industry_get(), app.company_set_industry(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_industry_get(), app.company_set_industry(jsonb) TO app_user;

-- Premiers pas: restated from 0531 with the first step 'industry' and its deferral flag.
CREATE OR REPLACE FUNCTION app.onboarding_status() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    c uuid := app._onboarding_company();
    flags app.onboarding_flags%ROWTYPE;
    data_targets text[] := app._onboarding_data_destinations();
    steps jsonb := '[]';
    complete integer := 0;
    finished boolean;
    seller jsonb;
    primary_owner uuid;
    has_manageable_owner boolean;
  BEGIN
    SELECT * INTO flags FROM app.onboarding_flags f WHERE f.company_id = c;

    -- 1370: the owner's trade comes first; skipping it keeps it open ('later') and it counts only once chosen.
    IF app.has_permission('company.edit') THEN
      finished := EXISTS (SELECT 1 FROM public.company_industries i WHERE i.company_id = c);
      steps := steps || jsonb_build_object('key', 'industry',
        'state', CASE WHEN finished THEN 'done' WHEN flags.industry_later THEN 'later' ELSE 'open' END,
        'destinations', ARRAY['industry']);
      complete := complete + finished::int;
    END IF;

    IF app.has_permission('company.edit') THEN
      seller := app._seller_legal();
      SELECT NOT EXISTS (
        SELECT 1 FROM public.invoice_mention_rules r
         WHERE r.required AND r.scope = 'seller'
           AND nullif(btrim(seller ->> split_part(r.key, '.', 2)), '') IS NULL
      ) INTO finished;
      steps := steps || jsonb_build_object('key', 'company', 'state', CASE WHEN finished THEN 'done' ELSE 'open' END,
                                           'destinations', ARRAY['company']);
      complete := complete + finished::int;
    END IF;

    IF cardinality(data_targets) > 0 THEN
      finished := (
        ('customer' = ANY(data_targets) AND EXISTS (
          SELECT 1 FROM public.customers r WHERE r.company_id = c AND r.active
            AND (NOT (SELECT app._rep_limited()) OR app._rep_customer_ok(r.id))
        )) OR
        ('supplier' = ANY(data_targets) AND EXISTS (
          SELECT 1 FROM public.suppliers r WHERE r.company_id = c AND r.active
        )) OR
        ('item' = ANY(data_targets) AND EXISTS (
          SELECT 1 FROM public.items r WHERE r.company_id = c AND r.active
        ))
      );
      steps := steps || jsonb_build_object(
        'key', 'data', 'state', CASE WHEN finished THEN 'done' WHEN flags.data_later THEN 'later' ELSE 'open' END,
        'destinations', data_targets);
      complete := complete + finished::int;
    END IF;

    IF app.has_permission('users.manage') THEN
      SELECT m.user_id INTO primary_owner
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = c AND m.active AND u.active AND NOT u.is_shop_account AND r.active AND r.is_owner
       ORDER BY m.created_at, m.user_id
       LIMIT 1;
      SELECT EXISTS (
        SELECT 1
          FROM public.memberships m
          JOIN public.users u ON u.id = m.user_id
          JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
         WHERE m.company_id = c AND m.active AND u.active AND NOT u.is_shop_account AND r.active
           AND m.user_id IS DISTINCT FROM primary_owner AND app._covers_role(c, r.id)
      ) INTO finished;
      steps := steps || jsonb_build_object(
        'key', 'team', 'state', CASE WHEN finished THEN 'done' WHEN flags.team_later THEN 'later' ELSE 'open' END,
        'destinations', ARRAY['team']);
      complete := complete + finished::int;
    END IF;

    IF app.has_permission('sales.view') AND app.has_permission('sales.manage') THEN
      -- Both destination lists join the customer under its partners.view policy.
      finished := app.has_permission('partners.view') AND (
        EXISTS (
          SELECT 1 FROM public.quotes q
          JOIN public.customers customer ON customer.company_id = q.company_id AND customer.id = q.customer_id
           WHERE q.company_id = c
        ) OR EXISTS (
          SELECT 1 FROM public.invoices i
          JOIN public.customers customer ON customer.company_id = i.company_id AND customer.id = i.customer_id
           WHERE i.company_id = c AND i.kind = 'invoice'
        )
      );
      steps := steps || jsonb_build_object('key', 'document', 'state', CASE WHEN finished THEN 'done' ELSE 'open' END,
                                           'destinations', ARRAY['quote', 'invoice']);
      complete := complete + finished::int;
    END IF;

    IF app.has_permission('users.manage') THEN
      WITH manageable_owners AS (
        SELECT m.user_id
          FROM public.memberships m
          JOIN public.users u ON u.id = m.user_id
          JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
         WHERE m.company_id = c AND m.active AND u.active AND NOT u.is_shop_account
           AND r.active AND r.is_owner AND app._covers_role(c, r.id)
      )
      SELECT EXISTS (SELECT 1 FROM manageable_owners),
             EXISTS (
               SELECT 1 FROM manageable_owners o
               JOIN public.enrolled_devices d ON d.company_id = c AND d.user_id = o.user_id
               LEFT JOIN auth.device_secrets ds ON ds.device_id = d.id
                WHERE d.revoked_at IS NULL AND d.kind IN ('phone', 'web') AND NOT coalesce(ds.is_shop, false)
             )
        INTO has_manageable_owner, finished;
      IF has_manageable_owner THEN
        steps := steps || jsonb_build_object('key', 'phone', 'state', CASE WHEN finished THEN 'done' ELSE 'open' END,
                                             'destinations', ARRAY['phone']);
        complete := complete + finished::int;
      END IF;
    END IF;

    RETURN jsonb_build_object('isOwner', app.is_owner(), 'hidden', coalesce(flags.hidden, false),
                              'steps', steps, 'done', complete, 'total', jsonb_array_length(steps));
  END
  $$;

CREATE OR REPLACE FUNCTION app.onboarding_set_later(p_step text, p_later boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    c uuid := app._onboarding_company();
  BEGIN
    IF p_step IS NULL OR p_step NOT IN ('data', 'team', 'industry') OR p_later IS NULL THEN
      RAISE EXCEPTION 'invalid_value';
    END IF;
    IF (p_step = 'data' AND cardinality(app._onboarding_data_destinations()) = 0)
       OR (p_step = 'team' AND NOT app.has_permission('users.manage'))
       OR (p_step = 'industry' AND NOT app.has_permission('company.edit')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_step = 'data' THEN
      IF p_later THEN
        INSERT INTO app.onboarding_flags (company_id, data_later) VALUES (c, true)
          ON CONFLICT (company_id) DO UPDATE SET data_later = true;
      ELSE
        UPDATE app.onboarding_flags SET data_later = false WHERE company_id = c AND data_later;
      END IF;
    ELSIF p_step = 'industry' THEN
      IF p_later THEN
        INSERT INTO app.onboarding_flags (company_id, industry_later) VALUES (c, true)
          ON CONFLICT (company_id) DO UPDATE SET industry_later = true;
      ELSE
        UPDATE app.onboarding_flags SET industry_later = false WHERE company_id = c AND industry_later;
      END IF;
    ELSE
      IF p_later THEN
        INSERT INTO app.onboarding_flags (company_id, team_later) VALUES (c, true)
          ON CONFLICT (company_id) DO UPDATE SET team_later = true;
      ELSE
        UPDATE app.onboarding_flags SET team_later = false WHERE company_id = c AND team_later;
      END IF;
    END IF;
  END
  $$;

-- Staff company page: + the owner's industry codes (0423 restated).
CREATE OR REPLACE FUNCTION staff.company_get(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    c public.companies;
    t public.plan_tiers;
    v_extra_packs integer;
    today date := app._casablanca_day(now());
  BEGIN
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO t FROM public.plan_tiers x WHERE x.code = c.plan_tier;
    v_extra_packs := app._plan_extra_ai_packs(c.id);
    RETURN jsonb_build_object(
      'id', c.id,
      'name', c.name,
      'planState', c.plan_state::text,
      'planTier', c.plan_tier,
      'maxLogins', t.max_logins,
      'activeLogins', app._plan_active_logins(c.id),
      'monthlyAiDocs', t.monthly_ai_docs,
      'extraAiDocs', v_extra_packs * t.extra_pack_docs,
      'usedAiDocs', app._plan_used_ai_docs(c.id),
      'access', app._plan_access(c.plan_state, c.trial_ends_on, today),
      'status', staff._company_status(c.plan_state, c.trial_ends_on),
      'trialEndsOn', c.trial_ends_on,
      'sectors', coalesce((SELECT jsonb_agg(s.sector ORDER BY s.sector) FROM public.company_sectors s WHERE s.company_id = c.id), '[]'::jsonb),
      -- 1370: what the owner said the company does (read only; codes only, never the free text), next to the staff sectors.
      'industries', coalesce((SELECT jsonb_agg(jsonb_build_object('industry', x.industry, 'primary', x.is_primary)
                                               ORDER BY x.is_primary DESC, x.industry)
                                FROM public.company_industries x WHERE x.company_id = c.id), '[]'::jsonb),
      'constructionPack', c.construction_pack,
      'createdAt', c.created_at,
      'activeUsers', (SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                       WHERE m.company_id = c.id AND m.active AND u.active),
      'lastActivityDay', (SELECT app._casablanca_day(max(x.created_at)) FROM auth.sessions x WHERE x.company_id = c.id),
      'bytesUsed', coalesce((SELECT st.bytes_used FROM public.company_storage st WHERE st.company_id = c.id), 0),
      'quotaBytes', coalesce((SELECT st.quota_bytes FROM public.company_storage st WHERE st.company_id = c.id), 1073741824),
      'planEvents', coalesce((
        SELECT jsonb_agg(jsonb_build_object('at', e.at, 'fromState', e.from_state::text, 'toState', e.to_state::text,
                                            'trialEndsOn', e.trial_ends_on, 'note', e.note) ORDER BY e.at DESC, e.id)
          FROM (SELECT * FROM public.company_plan_events y WHERE y.company_id = c.id ORDER BY y.at DESC, y.id LIMIT 50) e), '[]'::jsonb),
      'people', coalesce((
        SELECT jsonb_agg(jsonb_build_object('userId', p.user_id, 'kind', p.kind, 'name', p.display_name,
                                            'phoneMasked', staff._mask_phone(p.phone)))
          FROM staff._company_people(c.id) p), '[]'::jsonb),
      'aiSwitches', coalesce((
        SELECT jsonb_agg(jsonb_build_object('docType', a.doc_type, 'sector', a.sector, 'enabled', a.enabled, 'model', a.model,
                                            'packVersion', a.pack_version, 'setAt', a.set_at) ORDER BY a.doc_type)
          FROM public.ai_doc_switches a WHERE a.company_id = c.id), '[]'::jsonb),
      'aiBudget', jsonb_build_object('limitMicroUsd', app._ai_limit(c.id), 'monthSpentMicroUsd', app._ai_spent(c.id))
    );
  END
  $$;

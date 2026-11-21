-- Staff admin dashboard reads & writes for company pricing plans and extra 100-doc AI packs.
-- Only Mosaid staff (via admin.mosaid.ma) can change plans or add packs; every change is audited.

DROP FUNCTION staff.companies_list(text, text, text, integer);

CREATE FUNCTION staff.companies_list(p_token_hash text, p_search text, p_status text, p_page integer)
  RETURNS TABLE (id uuid, name text, plan_state text, plan_tier text, access text, status text, trial_ends_on date, sectors text[],
                 construction_pack boolean, created_at timestamptz, active_users integer, max_logins integer, active_logins integer,
                 monthly_ai_docs integer, extra_ai_docs integer, used_ai_docs integer, last_activity_day date,
                 bytes_used bigint, quota_bytes bigint, total bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    pg integer := coalesce(p_page, 1);
    q text := nullif(btrim(coalesce(p_search, '')), '');
    today date := app._casablanca_day(now());
  BEGIN
    IF pg < 1 OR pg > 10000 OR length(coalesce(q, '')) > 100
       OR (p_status IS NOT NULL AND p_status NOT IN ('trial', 'read_only', 'blocked', 'active', 'locked')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      WITH base AS (
        SELECT c.id, c.name, c.plan_state, c.plan_tier, t.max_logins, t.monthly_ai_docs, t.extra_pack_docs, c.trial_ends_on, c.construction_pack, c.created_at,
               staff._company_status(c.plan_state, c.trial_ends_on) AS status
          FROM public.companies c
          JOIN public.plan_tiers t ON t.code = c.plan_tier
         WHERE (q IS NULL OR strpos(lower(c.name), lower(q)) > 0)
      )
      SELECT b.id, b.name, b.plan_state::text, b.plan_tier, app._plan_access(b.plan_state, b.trial_ends_on, today), b.status, b.trial_ends_on,
             coalesce((SELECT array_agg(s.sector ORDER BY s.sector) FROM public.company_sectors s WHERE s.company_id = b.id), ARRAY[]::text[]),
             b.construction_pack, b.created_at,
             (SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
               WHERE m.company_id = b.id AND m.active AND u.active),
             b.max_logins,
             app._plan_active_logins(b.id),
             b.monthly_ai_docs,
             (app._plan_extra_ai_packs(b.id) * b.extra_pack_docs)::integer,
             app._plan_used_ai_docs(b.id),
             (SELECT app._casablanca_day(max(x.created_at)) FROM auth.sessions x WHERE x.company_id = b.id),
             coalesce(st.bytes_used, 0)::bigint, coalesce(st.quota_bytes, 1073741824)::bigint,
             count(*) OVER ()
        FROM base b
        LEFT JOIN public.company_storage st ON st.company_id = b.id
       WHERE p_status IS NULL OR b.status = p_status
       ORDER BY b.created_at DESC, b.id
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;

ALTER FUNCTION staff.companies_list(text, text, text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.companies_list(text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.companies_list(text, text, text, integer) TO app_staff;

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

ALTER FUNCTION staff.company_get(text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.company_get(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.company_get(text, uuid) TO app_staff;

-- Staff write: change a company's pricing plan tier (atelier / pro / marches).
CREATE FUNCTION staff.set_plan_tier_once(p_token_hash text, p_event uuid, p_company uuid, p_tier text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'tier', p_tier, 'reason', p_reason)::text);
    r jsonb;
    v_res jsonb;
  BEGIN
    r := staff._event_begin(p_event, 'set_plan_tier', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_tier IS NULL OR p_tier NOT IN ('atelier', 'pro', 'marches') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_res := app.admin_set_plan_tier(p_company, p_tier, left(coalesce(staff._clean_reason(p_reason), ''), 500), v);
    PERFORM staff._audit('staff', v, 'company.set_plan_tier', p_company, NULL, p_reason,
                         jsonb_build_object('planTier', v_res->>'fromTier'),
                         jsonb_build_object('planTier', v_res->>'toTier'), p_event);
    r := jsonb_build_object('companyId', p_company, 'planTier', p_tier);
    RETURN staff._event_done(p_event, 'set_plan_tier', h, v, r);
  END
  $$;

ALTER FUNCTION staff.set_plan_tier_once(text, uuid, uuid, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.set_plan_tier_once(text, uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.set_plan_tier_once(text, uuid, uuid, text, text) TO app_staff;

-- Staff write: add 1..100 packs of 100 AI documents for the current Casablanca month.
CREATE FUNCTION staff.add_ai_doc_pack_once(p_token_hash text, p_event uuid, p_company uuid, p_packs integer, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'packs', p_packs, 'reason', p_reason)::text);
    r jsonb;
    v_res jsonb;
  BEGIN
    r := staff._event_begin(p_event, 'add_ai_doc_pack', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_packs IS NULL OR p_packs < 1 OR p_packs > 100 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_res := app.admin_add_ai_doc_pack(p_company, p_packs, left(coalesce(staff._clean_reason(p_reason), ''), 500), v);
    PERFORM staff._audit('staff', v, 'company.add_ai_doc_pack', p_company, NULL, p_reason,
                         NULL, v_res, p_event);
    RETURN staff._event_done(p_event, 'add_ai_doc_pack', h, v, v_res);
  END
  $$;

ALTER FUNCTION staff.add_ai_doc_pack_once(text, uuid, uuid, integer, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.add_ai_doc_pack_once(text, uuid, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.add_ai_doc_pack_once(text, uuid, uuid, integer, text) TO app_staff;

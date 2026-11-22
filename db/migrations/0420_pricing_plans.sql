-- Pricing plans (atelier / pro / marches), extra 100-doc AI packs, tier audit log, and plan-aware helpers.
-- Existing companies default to 'pro' without locking out any existing login or deleting any data.

CREATE TABLE public.plan_tiers (
  code                         text PRIMARY KEY CHECK (code IN ('atelier', 'pro', 'marches')),
  label_fr                     text NOT NULL,
  price_month_dh               integer NOT NULL CHECK (price_month_dh > 0),
  price_year_dh                integer NOT NULL CHECK (price_year_dh > 0),
  max_logins                   integer NOT NULL CHECK (max_logins > 0),
  monthly_ai_docs              integer NOT NULL CHECK (monthly_ai_docs >= 0),
  monthly_ai_budget_micro_usd  bigint NOT NULL CHECK (monthly_ai_budget_micro_usd >= 0),
  extra_pack_docs              integer NOT NULL DEFAULT 100 CHECK (extra_pack_docs > 0),
  extra_pack_budget_micro_usd  bigint NOT NULL DEFAULT 4000000 CHECK (extra_pack_budget_micro_usd >= 0),
  sort_order                   integer NOT NULL UNIQUE
);

ALTER TABLE public.plan_tiers OWNER TO app_owner;
REVOKE ALL ON public.plan_tiers FROM PUBLIC;
GRANT SELECT ON public.plan_tiers TO app_user;

INSERT INTO public.plan_tiers (
  code, label_fr, price_month_dh, price_year_dh, max_logins,
  monthly_ai_docs, monthly_ai_budget_micro_usd, extra_pack_docs, extra_pack_budget_micro_usd, sort_order
) VALUES
  ('atelier', 'Atelier', 249, 2490,  5, 100,  4000000, 100, 4000000, 1),
  ('pro',     'Pro',     499, 4990, 12, 300, 12000000, 100, 4000000, 2),
  ('marches', 'Marchés', 899, 8990, 25, 600, 24000000, 100, 4000000, 3);

ALTER TABLE public.companies
  ADD COLUMN plan_tier text NOT NULL DEFAULT 'pro' REFERENCES public.plan_tiers(code);

-- Extra 100-document AI packs added by Mosaid staff for a specific Casablanca calendar month.
CREATE TABLE public.company_ai_doc_packs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id),
  month_start date NOT NULL,
  packs       integer NOT NULL CHECK (packs BETWEEN 1 AND 100),
  docs_added  integer NOT NULL CHECK (docs_added = packs * 100),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  added_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  added_by    uuid
);

CREATE INDEX company_ai_doc_packs_company_month_idx
  ON public.company_ai_doc_packs (company_id, month_start);

ALTER TABLE public.company_ai_doc_packs OWNER TO app_owner;
ALTER TABLE public.company_ai_doc_packs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_ai_doc_packs FROM PUBLIC, app_user;
GRANT SELECT ON public.company_ai_doc_packs TO app_user;

CREATE POLICY company_ai_doc_packs_select ON public.company_ai_doc_packs
  FOR SELECT TO app_user
  USING (company_id = app.current_company_id());

CREATE TRIGGER company_ai_doc_packs_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.company_ai_doc_packs
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Append-only history of company plan tier changes (staff / CLI only).
CREATE TABLE public.company_plan_tier_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id),
  at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  from_tier   text NOT NULL REFERENCES public.plan_tiers(code),
  to_tier     text NOT NULL REFERENCES public.plan_tiers(code),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  changed_by  uuid
);

CREATE INDEX company_plan_tier_events_company_at_idx
  ON public.company_plan_tier_events (company_id, at DESC);

ALTER TABLE public.company_plan_tier_events OWNER TO app_owner;
ALTER TABLE public.company_plan_tier_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_plan_tier_events FROM PUBLIC, app_user;
GRANT SELECT ON public.company_plan_tier_events TO app_user;

CREATE POLICY company_plan_tier_events_select ON public.company_plan_tier_events
  FOR SELECT TO app_user
  USING (company_id = app.current_company_id());

CREATE TRIGGER company_plan_tier_events_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.company_plan_tier_events
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Current company's plan tier ('atelier' | 'pro' | 'marches').
CREATE FUNCTION app.company_plan_tier() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT c.plan_tier
      FROM public.companies c
     WHERE c.id = app.current_company_id();
  $$;

ALTER FUNCTION app.company_plan_tier() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.company_plan_tier() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_plan_tier() TO app_user;

-- Permission codes excluded by a company's current plan tier (hides modules, never deletes data).
-- Reuses the same me.permissions filtering mechanism as construction_pack_codes().
CREATE FUNCTION app.plan_excluded_codes(p_tier text DEFAULT NULL) RETURNS text[]
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_tier text := coalesce(p_tier, app.company_plan_tier());
    v_marches text[] := ARRAY[
      'tenders.view', 'tenders.manage', 'tenders.submit',
      'contracts.view', 'contracts.manage', 'contracts.post'
    ];
    v_pro text[] := ARRAY[
      'production.draft', 'production.manage', 'production.confirm',
      'sites.view', 'sites.view_all', 'sites.manage', 'site_requests.draft',
      'attendance.draft', 'attendance.approve',
      'pricelists.manage', 'credit.manage', 'sales.own',
      'crm.view', 'crm.view_all', 'crm.manage', 'crm.configure',
      'projects.manage', 'projects.assign_run', 'projects.close', 'tasks.manage',
      'timesheets.log', 'timesheets.approve'
    ];
  BEGIN
    IF v_tier = 'marches' THEN
      RETURN ARRAY[]::text[];
    ELSIF v_tier = 'pro' THEN
      RETURN v_marches;
    ELSE
      RETURN v_marches || v_pro;
    END IF;
  END
  $$;

ALTER FUNCTION app.plan_excluded_codes(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.plan_excluded_codes(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.plan_excluded_codes(text) TO app_user;

-- Current Casablanca month extra AI document packs & documents for a company.
CREATE FUNCTION app._plan_extra_ai_packs(p_company uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(p.packs), 0)::integer
      FROM public.company_ai_doc_packs p
     WHERE p.company_id = p_company
       AND p.month_start = app._ai_month_start()::date;
  $$;

ALTER FUNCTION app._plan_extra_ai_packs(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._plan_extra_ai_packs(uuid) FROM PUBLIC;

-- Active personal logins for a company (excludes shared shop accounts).
CREATE FUNCTION app._plan_active_logins(p_company uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT count(*)::integer
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = p_company
       AND m.active
       AND u.active
       AND NOT u.is_shop_account;
  $$;

ALTER FUNCTION app._plan_active_logins(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._plan_active_logins(uuid) FROM PUBLIC;

-- AI documents read this Casablanca month (counts completed 'inbox_read' ok rows + active in-flight reservations).
CREATE FUNCTION app._plan_used_ai_docs(p_company uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (
      (SELECT count(*)::integer
         FROM public.ai_usage u
        WHERE u.company_id = p_company
          AND u.task = 'inbox_read'
          AND u.outcome = 'ok'
          AND u.created_at >= app._ai_month_start())
      +
      (SELECT count(*)::integer
         FROM public.inbox_items i
        WHERE i.company_id = p_company
          AND i.ai_reserve_id IS NOT NULL
          AND i.ai_reserved_at >= app._ai_month_start())
    )::integer;
  $$;

ALTER FUNCTION app._plan_used_ai_docs(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._plan_used_ai_docs(uuid) FROM PUBLIC;

-- Read-only plan summary for the customer's Paramètres page.
CREATE FUNCTION app.plan_summary() RETURNS TABLE (
  tier                 text,
  tier_label           text,
  max_logins           integer,
  active_logins        integer,
  monthly_ai_docs      integer,
  extra_ai_docs        integer,
  used_ai_docs         integer,
  ai_budget_micro_usd  bigint,
  ai_spent_micro_usd   bigint
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_tier public.plan_tiers;
    v_extra_packs integer;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    SELECT t.* INTO v_tier
      FROM public.companies c
      JOIN public.plan_tiers t ON t.code = c.plan_tier
     WHERE c.id = v_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_extra_packs := app._plan_extra_ai_packs(v_company);
    RETURN QUERY SELECT
      v_tier.code,
      v_tier.label_fr,
      v_tier.max_logins,
      app._plan_active_logins(v_company),
      v_tier.monthly_ai_docs,
      (v_extra_packs * v_tier.extra_pack_docs)::integer,
      app._plan_used_ai_docs(v_company),
      app._ai_limit(v_company),
      app._ai_spent(v_company);
  END
  $$;

ALTER FUNCTION app.plan_summary() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.plan_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.plan_summary() TO app_user;

-- Staff-only (not granted to app_user): change a company's plan tier. Never deletes data or deactivates users.
CREATE FUNCTION app.admin_set_plan_tier(p_company_id uuid, p_tier text, p_note text DEFAULT '', p_staff_id uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_old text;
    v_note text := left(coalesce(btrim(p_note), ''), 500);
  BEGIN
    IF p_company_id IS NULL OR p_tier IS NULL OR NOT EXISTS (SELECT 1 FROM public.plan_tiers WHERE code = p_tier) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT c.plan_tier INTO v_old FROM public.companies c WHERE c.id = p_company_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.companies SET plan_tier = p_tier WHERE id = p_company_id AND plan_tier IS DISTINCT FROM p_tier;
    INSERT INTO public.company_plan_tier_events (company_id, from_tier, to_tier, note, changed_by)
    VALUES (p_company_id, v_old, p_tier, v_note, p_staff_id);
    RETURN jsonb_build_object('companyId', p_company_id, 'fromTier', v_old, 'toTier', p_tier);
  END
  $$;

ALTER FUNCTION app.admin_set_plan_tier(uuid, text, text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.admin_set_plan_tier(uuid, text, text, uuid) FROM PUBLIC, app_user;

-- Staff-only (not granted to app_user): add 1..100 packs of 100 AI documents to the current Casablanca month.
CREATE FUNCTION app.admin_add_ai_doc_pack(p_company_id uuid, p_packs integer, p_note text DEFAULT '', p_staff_id uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_tier public.plan_tiers;
    v_month date := app._ai_month_start()::date;
    v_note text := left(coalesce(btrim(p_note), ''), 500);
    v_docs integer;
    v_total_extra integer;
  BEGIN
    IF p_company_id IS NULL OR p_packs IS NULL OR p_packs < 1 OR p_packs > 100 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT t.* INTO v_tier
      FROM public.companies c
      JOIN public.plan_tiers t ON t.code = c.plan_tier
     WHERE c.id = p_company_id
       FOR UPDATE OF c;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_docs := p_packs * v_tier.extra_pack_docs;
    INSERT INTO public.company_ai_doc_packs (company_id, month_start, packs, docs_added, note, added_by)
    VALUES (p_company_id, v_month, p_packs, v_docs, v_note, p_staff_id);
    v_total_extra := app._plan_extra_ai_packs(p_company_id) * v_tier.extra_pack_docs;
    RETURN jsonb_build_object(
      'companyId', p_company_id,
      'monthStart', v_month,
      'packsAdded', p_packs,
      'docsAdded', v_docs,
      'extraAiDocs', v_total_extra,
      'totalMonthlyQuota', v_tier.monthly_ai_docs + v_total_extra
    );
  END
  $$;

ALTER FUNCTION app.admin_add_ai_doc_pack(uuid, integer, text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.admin_add_ai_doc_pack(uuid, integer, text, uuid) FROM PUBLIC, app_user;

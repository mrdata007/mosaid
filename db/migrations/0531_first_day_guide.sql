-- First-day guide. A company has no row until dismissal or a deferral.
CREATE TABLE app.onboarding_flags (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  hidden boolean NOT NULL DEFAULT false,
  data_later boolean NOT NULL DEFAULT false,
  team_later boolean NOT NULL DEFAULT false
);
ALTER TABLE app.onboarding_flags OWNER TO app_owner;
ALTER TABLE app.onboarding_flags ENABLE ROW LEVEL SECURITY;

-- At rollout, only companies with active owners and no retained evidence of an
-- owner signing in here remain eligible. Shared-PC human sign-ins count.
WITH active_owners AS (
  SELECT m.company_id, m.user_id
    FROM public.memberships m
    JOIN public.users u ON u.id = m.user_id
    JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
   WHERE m.active AND u.active AND NOT u.is_shop_account AND r.active AND r.is_owner
), company_cohort AS (
  SELECT o.company_id, bool_or(EXISTS (
    SELECT 1 FROM auth.sessions s WHERE s.company_id = o.company_id AND s.user_id = o.user_id
  )) AS owner_signed_in
    FROM active_owners o GROUP BY o.company_id
)
INSERT INTO app.onboarding_flags (company_id, hidden)
SELECT c.id, true
  FROM public.companies c
  LEFT JOIN company_cohort cohort ON cohort.company_id = c.id
 WHERE coalesce(cohort.owner_signed_in, true);

CREATE FUNCTION app._onboarding_company() RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    IF c IS NULL THEN RAISE EXCEPTION 'not_member'; END IF;
    IF app.is_connector()
       OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account)
       OR NOT (app.is_owner() OR app.has_permission('users.manage')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN c;
  END
  $$;

-- Keep these conditions in step with the route aliases and import target metas.
CREATE FUNCTION app._onboarding_data_destinations() RETURNS text[]
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT CASE WHEN app.has_permission('data.import') THEN
      array_remove(ARRAY[
        CASE WHEN app.has_permission('partners.view') AND app.has_permission('partners.edit') THEN 'customer' END,
        CASE WHEN app.has_permission('partners.view') AND app.has_permission('partners.edit')
                   AND app.has_permission('purchases.view') THEN 'supplier' END,
        CASE WHEN app.has_permission('catalog.edit') AND (
          app.has_permission('sales.view') OR app.has_permission('stock.view_movements')
          OR app.has_permission('purchases.view')
        ) THEN 'item' END
      ], NULL)
    ELSE '{}'::text[] END
  $$;

CREATE FUNCTION app.onboarding_status() RETURNS jsonb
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

CREATE FUNCTION app.onboarding_set_later(p_step text, p_later boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    c uuid := app._onboarding_company();
  BEGIN
    IF p_step IS NULL OR p_step NOT IN ('data', 'team') OR p_later IS NULL THEN
      RAISE EXCEPTION 'invalid_value';
    END IF;
    IF (p_step = 'data' AND cardinality(app._onboarding_data_destinations()) = 0)
       OR (p_step = 'team' AND NOT app.has_permission('users.manage')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_step = 'data' THEN
      IF p_later THEN
        INSERT INTO app.onboarding_flags (company_id, data_later) VALUES (c, true)
          ON CONFLICT (company_id) DO UPDATE SET data_later = true;
      ELSE
        UPDATE app.onboarding_flags SET data_later = false WHERE company_id = c AND data_later;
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

CREATE FUNCTION app.onboarding_hide() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    c uuid := app._onboarding_company();
  BEGIN
    IF NOT app.is_owner() THEN RAISE EXCEPTION 'forbidden_role'; END IF;
    INSERT INTO app.onboarding_flags AS f (company_id, hidden) VALUES (c, true)
      ON CONFLICT (company_id) DO UPDATE SET hidden = true WHERE NOT f.hidden;
  END
  $$;

ALTER FUNCTION app._onboarding_company() OWNER TO app_owner;
ALTER FUNCTION app._onboarding_data_destinations() OWNER TO app_owner;
ALTER FUNCTION app.onboarding_status() OWNER TO app_owner;
ALTER FUNCTION app.onboarding_set_later(text, boolean) OWNER TO app_owner;
ALTER FUNCTION app.onboarding_hide() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._onboarding_company(), app._onboarding_data_destinations(),
  app.onboarding_status(), app.onboarding_set_later(text, boolean), app.onboarding_hide() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.onboarding_status(), app.onboarding_set_later(text, boolean),
  app.onboarding_hide() TO app_user;

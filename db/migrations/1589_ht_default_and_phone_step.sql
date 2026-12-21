-- 1589: Ali decisions #2 (S4 HT question / op) and #6 (P3 "Votre téléphone" step requires a phone device).
--
-- 1. public.companies.prices_include_vat DEFAULT false was already set by 0036_departments_and_pricing.sql, so
--    the ALTER ... SET DEFAULT false below is a no-op kept for clarity (it changes nothing for prices or existing
--    companies, which keep their current mode). The real changes for S4 are the first-day setup question
--    "Vos prix sont-ils HT ou TTC ?" and the new company.set_prices_include_vat API op (wrapping existing
--    app.set_company_prices_include_vat from 0028_sales_documents.sql, guard: company.edit).
-- 2. Restate app.onboarding_status() from 1370_company_industry.sql changing only the 'phone' step device check:
--      d.kind IN ('phone', 'web')  ->  d.kind = 'phone'
--    So signing in from a desktop/web browser no longer marks "Votre téléphone" as done.

ALTER TABLE public.companies ALTER COLUMN prices_include_vat SET DEFAULT false;

-- Premiers pas: restated from 1370_company_industry.sql; only change is d.kind = 'phone'.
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
                WHERE d.revoked_at IS NULL AND d.kind = 'phone' AND NOT coalesce(ds.is_shop, false)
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

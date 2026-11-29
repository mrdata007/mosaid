-- 0771 (Block B3): built-in read-only accountant template role ('comptable_lecture').
-- Holds every read / export permission an outside accountant needs without any write, post,
-- approval or HR pay (wages.view / employees.view) permission.
-- Restates app.create_template_roles(uuid) from 0079_chantiers.sql:114-157 and backfills
-- every existing company that does not have the role yet.

ALTER TABLE public.template_role_permissions DROP CONSTRAINT template_role_permissions_template_key_check;
ALTER TABLE public.template_role_permissions ADD CONSTRAINT template_role_permissions_template_key_check
  CHECK (template_key IN ('admin', 'achats', 'ventes', 'finance', 'rh', 'magasin', 'production',
                          'checker', 'worker', 'rep', 'driver', 'office', 'chef_chantier',
                          'comptable_lecture'));

INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT 'comptable_lecture', c FROM unnest(ARRAY[
  'numbering.view',
  'partners.view',
  'sale_prices.view',
  'purchase_prices.view',
  'sales.view',
  'purchases.view',
  'payments.view',
  'supplier_payments.view',
  'cash.view',
  'bank.view',
  'expenses.view',
  'vat.view',
  'stock.view_movements',
  'stock_value.view',
  'drive.view'
]) AS c;

CREATE OR REPLACE FUNCTION app.create_template_roles(p_company_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t record;
    rid uuid;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = p_company_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    FOR t IN
      SELECT * FROM (VALUES
        (1,  'owner',             'owner',                     true,  false),
        (2,  'admin',             'admin',                     false, false),
        (3,  'achats',            'Achats',                    false, false),
        (4,  'ventes',            'Ventes',                    false, false),
        (5,  'finance',           'Finance',                   false, false),
        (6,  'rh',                'RH',                        false, false),
        (7,  'magasin',           'Magasin',                   false, true),
        (8,  'production',        'Production',                false, false),
        (9,  'checker',           'checker',                   false, false),
        (10, 'worker',            'worker',                    false, true),
        (11, 'rep',               'rep',                       false, false),
        (12, 'driver',            'driver',                    false, false),
        (13, 'chef_chantier',     'Chef de chantier',          false, false),
        (14, 'comptable_lecture', 'Comptable (lecture seule)', false, false)
      ) AS v (ord, key, name, is_owner, draft_only)
      ORDER BY ord
    LOOP
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM public.company_roles r
         WHERE r.company_id = p_company_id AND (r.template_key = t.key OR lower(r.name) = lower(t.name)));
      INSERT INTO public.company_roles (company_id, name, template_key, is_owner, draft_only)
        VALUES (p_company_id, t.name, t.key, t.is_owner, t.draft_only)
        RETURNING id INTO rid;
      IF NOT t.is_owner THEN
        INSERT INTO public.role_permissions (company_id, role_id, permission_code)
          SELECT p_company_id, rid, tp.permission_code
            FROM public.template_role_permissions tp
           WHERE tp.template_key = t.key;
      END IF;
    END LOOP;
  END
  $$;

ALTER FUNCTION app.create_template_roles(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.create_template_roles(uuid) FROM PUBLIC;

SELECT app.create_template_roles(c.id) FROM public.companies c ORDER BY c.id;

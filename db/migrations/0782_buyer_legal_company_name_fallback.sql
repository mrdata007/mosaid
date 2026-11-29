-- 0782 (Block D / D5): default company customer legal_name to name in app._buyer_legal.
--
-- Restates app._buyer_legal(uuid) copied from 0029_invoices.sql (lines 277-284, the highest-numbered
-- migration defining it; no later migration or pg_get_functiondef rewrite touches it).
--
-- When a company customer (is_company = true) has no separate raison sociale typed (NULL or blank),
-- fall back to c.name so the first invoice does not fail late with missing_mentions (matches the
-- partner importer rule in api/src/imports/targets/partners.ts). Private persons (is_company = false)
-- keep c.legal_name as stored (0654 already handles buyer.legal_name for individuals).
--
-- Same signature, volatility, search_path, owner and grants as 0029 (CREATE OR REPLACE preserves them).

CREATE OR REPLACE FUNCTION app._buyer_legal(p_customer_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
             'name', c.name,
             'legal_name', CASE WHEN c.is_company THEN coalesce(nullif(btrim(c.legal_name), ''), c.name) ELSE c.legal_name END,
             'ice', c.ice, 'tax_id', c.tax_id,
             'address', c.address, 'city', c.city, 'is_company', c.is_company, 'legal_rev', c.legal_rev)
      FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.id = p_customer_id
  $$;

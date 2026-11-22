-- Read projections and company-owned, revisioned PV evidence. Only the native app writes.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_procurement_reader') THEN
    CREATE ROLE app_procurement_reader NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA app TO app_procurement_reader;

CREATE FUNCTION app.procurement_catalog(p_day date, p_skus text[] DEFAULT NULL)
RETURNS TABLE (sku text, designation text, base_unit text, conversions jsonb, unit_cost_centimes numeric, cost_basis text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE company uuid := app.current_company_id();
BEGIN
  PERFORM app.require_permission('tenders.view');
  PERFORM app.require_permission('costs.view');
  IF NOT app.can_see_stock_value() THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  RETURN QUERY
    SELECT i.id::text, left(concat_ws(' / ', i.name, nullif(product.name,i.name)),2000), u.code, coalesce(pack.factors, '{}'::jsonb),
           CASE WHEN stock.qty > 0 AND stock.value >= 0 THEN stock.value / stock.qty END,
           c.cost_basis::text
      FROM public.items i
      JOIN public.companies c ON c.id = i.company_id
      JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
      LEFT JOIN public.products product ON product.company_id = i.company_id AND product.stock_item_id = i.id AND product.active
      LEFT JOIN LATERAL (
        SELECT sum(m.qty_base) qty, sum(m.value_centimes) value
          FROM public.stock_movements m
         WHERE m.company_id = company AND m.item_id = i.id
           AND m.occurred_at < ((p_day + 1)::timestamp AT TIME ZONE 'Africa/Casablanca')
      ) stock ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_object_agg(pu.code, x.factor_to_base::text) factors
          FROM public.item_unit_conversions x JOIN public.units pu ON pu.id = x.unit_id AND pu.company_id = company
         WHERE x.company_id = company AND x.item_id = i.id
      ) pack ON true
     WHERE i.company_id = company AND i.active AND (p_skus IS NULL OR i.id::text = ANY(p_skus))
     ORDER BY i.id;
END $$;

CREATE TABLE public.tender_pv_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies,
  portal_ref text NOT NULL, portal_org text NOT NULL, lot_no integer NOT NULL CHECK (lot_no > 0),
  notice_id uuid REFERENCES public.tender_notices(id),
  revision integer NOT NULL CHECK (revision > 0), award_date date NOT NULL,
  pv_sha256 text NOT NULL CHECK (pv_sha256 ~ '^[0-9a-f]{64}$'),
  publication jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, portal_ref, portal_org, lot_no, revision)
);
ALTER TABLE public.tender_pv_revisions OWNER TO app_owner;
ALTER TABLE public.tender_pv_revisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY procurement_pv_read ON public.tender_pv_revisions FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));

CREATE FUNCTION app.procurement_record_pv(p_event uuid, p_publication jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE
  tenant uuid := app.current_company_id();
  ref text := p_publication #>> '{key,ref_consultation}';
  org text := lower(p_publication #>> '{key,org_acronyme}');
  lot_text text := p_publication ->> 'lot';
  lot integer;
  award_day text := p_publication ->> 'award_date';
  digest text := p_publication ->> 'pv_sha256';
  fingerprint text := md5(p_publication::text);
  prev public.tender_pv_revisions;
  seen uuid;
  outcome text;
BEGIN
  PERFORM app.require_permission('tenders.manage');
  IF ref IS NULL OR ref !~ '^[0-9]{1,20}$' OR org IS NULL OR org !~ '^[a-z0-9_-]{1,40}$'
     OR coalesce(lot_text, '') !~ '^[1-9][0-9]{0,8}$'
     OR coalesce(award_day, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR NOT pg_input_is_valid(award_day, 'date')
     OR coalesce(digest, '') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_event'; END IF;
  lot := lot_text::integer;
  seen := app._event_begin(p_event, 'procurement_pv', fingerprint);
  IF seen IS NOT NULL THEN
    RETURN jsonb_build_object('id', seen, 'persistence', 'UNCHANGED');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('/',tenant,org,ref,lot),0));
  SELECT * INTO prev FROM public.tender_pv_revisions p
   WHERE (p.company_id,p.portal_org,p.portal_ref,p.lot_no)=(tenant,org,ref,lot) ORDER BY p.revision DESC LIMIT 1;
  IF prev.publication = p_publication THEN
    seen := prev.id;
    outcome := 'UNCHANGED';
  ELSE
    INSERT INTO public.tender_pv_revisions(company_id,portal_ref,portal_org,lot_no,notice_id,revision,award_date,pv_sha256,publication)
    VALUES (tenant,ref,org,lot,(SELECT n.id FROM public.tender_notices n WHERE lower(n.portal_org)=org AND n.portal_ref=ref
      ORDER BY n.read_at DESC, n.id LIMIT 1),
      coalesce(prev.revision,0)+1,award_day::date,digest,p_publication) RETURNING id INTO seen;
    outcome := CASE WHEN prev.id IS NULL THEN 'CREATED' ELSE 'UPDATED' END;
  END IF;
  PERFORM app._event_end(p_event,'procurement_pv',fingerprint,seen);
  RETURN jsonb_build_object('id',seen,'persistence',outcome);
END $$;

CREATE FUNCTION app.procurement_publications(p_as_of date) RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  PERFORM app.require_permission('tenders.view');
  RETURN QUERY SELECT selected.publication FROM (
    SELECT DISTINCT ON (p.portal_org,p.portal_ref,p.lot_no) p.publication, p.award_date
      FROM public.tender_pv_revisions p WHERE p.company_id = app.current_company_id()
      ORDER BY p.portal_org,p.portal_ref,p.lot_no,p.revision DESC
  ) selected WHERE p_as_of IS NULL OR selected.award_date <= p_as_of;
END $$;

ALTER FUNCTION app.procurement_catalog(date,text[]) OWNER TO app_owner;
ALTER FUNCTION app.procurement_publications(date) OWNER TO app_owner;
ALTER FUNCTION app.procurement_record_pv(uuid,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.procurement_catalog(date,text[]), app.procurement_publications(date), app.procurement_record_pv(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.procurement_catalog(date,text[]), app.procurement_publications(date) TO app_procurement_reader;
GRANT EXECUTE ON FUNCTION app.procurement_record_pv(uuid,jsonb) TO app_user;


-- The optimizer's preview and persisted lots use the identical group-level centime rule.
CREATE FUNCTION app.bpde_vat_centimes(p_ht bigint, p_rate integer) RETURNS bigint
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT round(p_ht::numeric * p_rate / 10000)::bigint $$;
ALTER FUNCTION app.bpde_vat_centimes(bigint,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.bpde_vat_centimes(bigint,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bpde_vat_centimes(bigint,integer) TO app_user;
CREATE OR REPLACE FUNCTION app.tender_amounts(p_tender uuid)
  RETURNS TABLE (lot_id uuid, rate_bp integer, ht_centimes bigint, vat_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT g.lid, g.rate, g.ht, app.bpde_vat_centimes(g.ht,g.rate)
      FROM (SELECT x.lot_id AS lid, x.vat_rate_bp AS rate, sum(x.ht_centimes)::bigint AS ht
              FROM public.tender_price_lines x
             WHERE x.tender_id = p_tender AND x.kind = 'prix' AND x.ht_centimes IS NOT NULL
             GROUP BY x.lot_id, x.vat_rate_bp) g
  $$;

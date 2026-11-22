-- An archive is one immutable PV. User uploads belong to their company. Only the existing
-- portal importer may publish a shared PV. Never write company-supplied data into tender_notices.
CREATE TABLE public.tender_pv_archives (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid REFERENCES public.companies,
  notice_id uuid REFERENCES public.tender_notices,
  portal_org text NOT NULL CHECK (portal_org ~ '^[A-Za-z0-9_-]{1,40}$'),
  portal_ref text NOT NULL CHECK (portal_ref ~ '^[0-9]{1,20}$'),
  category text NOT NULL CHECK (category IN ('travaux','services','fournitures')),
  buyer_name text NOT NULL CHECK (length(btrim(buyer_name)) BETWEEN 1 AND 300),
  region_code text NOT NULL CHECK (length(btrim(region_code)) BETWEEN 1 AND 80),
  opening_date date NOT NULL,
  media_type text NOT NULL CHECK (media_type IN ('text/html','application/pdf')),
  source_url text,
  ingested_at timestamptz NOT NULL DEFAULT now(),
  ingested_by uuid,
  parsed_sha256 text NOT NULL,
  FOREIGN KEY (company_id,ingested_by) REFERENCES public.memberships(company_id,user_id),
  CHECK ((company_id IS NULL) = (ingested_by IS NULL)),
  raw_content bytea NOT NULL CHECK (octet_length(raw_content) BETWEEN 1 AND 20971520),
  sha256 text GENERATED ALWAYS AS (encode(sha256(raw_content),'hex')) STORED,
  UNIQUE NULLS NOT DISTINCT (company_id,portal_org,portal_ref,sha256)
);
CREATE TABLE public.tender_pv_lots (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid REFERENCES public.companies,
  archive_id bigint NOT NULL REFERENCES public.tender_pv_archives,
  lot_no integer NOT NULL CHECK (lot_no BETWEEN 1 AND 999),
  estimate_ht_centimes bigint NOT NULL CHECK (estimate_ht_centimes BETWEEN 1 AND 100000000000000),
  audit jsonb NOT NULL,
  UNIQUE (archive_id,lot_no)
);
CREATE TABLE public.tender_pv_bids (
  company_id uuid REFERENCES public.companies,
  lot_id bigint NOT NULL REFERENCES public.tender_pv_lots,
  competitor_name text NOT NULL CHECK (length(btrim(competitor_name)) BETWEEN 1 AND 300),
  established_in_morocco boolean,
  status text NOT NULL CHECK (status IN ('RETENUE','ECARTEE_TECHNIQUE','ECARTEE_ANORMALEMENT_BASSE','ECARTEE_EXCESSIVE')),
  before_ht_centimes bigint CHECK (before_ht_centimes BETWEEN 0 AND 100000000000000),
  after_ht_centimes bigint CHECK (after_ht_centimes BETWEEN 0 AND 100000000000000),
  official_winner boolean NOT NULL,
  PRIMARY KEY (lot_id,competitor_name),
  CHECK (status <> 'RETENUE' OR coalesce(after_ht_centimes,before_ht_centimes) > 0 AND coalesce(after_ht_centimes,before_ht_centimes) IS NOT NULL)
);
CREATE UNIQUE INDEX tender_pv_one_winner ON public.tender_pv_bids(lot_id) WHERE official_winner;
CREATE INDEX tender_pv_history ON public.tender_pv_archives(category,company_id,portal_org,portal_ref,id DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tender_pv_archives','tender_pv_lots','tender_pv_bids'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner',t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY pv_read ON public.%I FOR SELECT TO app_user USING (
      (company_id IS NULL OR company_id = (SELECT app.current_company_id())) AND (SELECT app.has_permission(''tenders.view'')))',t);
  END LOOP;
END $$;
-- No app_user table writes or raw-file grant; expose structured reads through the permission-checked function.

CREATE FUNCTION app._store_tender_pv(c uuid, m jsonb, raw bytea, lots jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE a bigint; l jsonb; lid bigint; stored public.tender_pv_archives;
BEGIN
  IF jsonb_typeof(lots) IS DISTINCT FROM 'array' OR jsonb_array_length(lots) NOT BETWEEN 1 AND 999 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('/',c,m->>'org',m->>'ref'),0));
  SELECT * INTO stored FROM public.tender_pv_archives
    WHERE company_id IS NOT DISTINCT FROM c AND portal_org = m->>'org' AND portal_ref = m->>'ref'
      AND sha256 = encode(sha256(raw),'hex');
  IF FOUND THEN
    IF (stored.category,stored.region_code,stored.buyer_name,stored.opening_date) IS DISTINCT FROM
       (m->>'category',m->>'region',m->>'buyer',(m->>'openingDate')::date)
       OR stored.parsed_sha256 <> encode(sha256(convert_to(lots::text,'UTF8')),'hex') THEN RAISE EXCEPTION 'invalid_input'; END IF;
    RETURN stored.id;
  END IF;
  INSERT INTO public.tender_pv_archives(company_id,notice_id,portal_org,portal_ref,category,buyer_name,region_code,
      opening_date,media_type,source_url,raw_content,ingested_by,parsed_sha256)
    VALUES (c,(SELECT id FROM public.tender_notices WHERE portal_org=m->>'org' AND portal_ref=m->>'ref' AND source='pmmp'),
      m->>'org',m->>'ref',m->>'category',m->>'buyer',m->>'region',(m->>'openingDate')::date,m->>'mediaType',m->>'sourceUrl',raw,
      CASE WHEN c IS NOT NULL THEN app.current_user_id() END,encode(sha256(convert_to(lots::text,'UTF8')),'hex'))
    RETURNING id INTO a;
  FOR l IN SELECT value FROM jsonb_array_elements(lots) LOOP
    INSERT INTO public.tender_pv_lots(company_id,archive_id,lot_no,estimate_ht_centimes,audit)
      VALUES (c,a,(l->>'lotNo')::integer,(l->>'estimateHtCentimes')::bigint,l->'audit') RETURNING id INTO lid;
    INSERT INTO public.tender_pv_bids(company_id,lot_id,competitor_name,established_in_morocco,status,
        before_ht_centimes,after_ht_centimes,official_winner)
      SELECT c,lid,b."competitorName",b."establishedInMorocco",b.status,b."beforeHtCentimes",b."afterHtCentimes",b."officialWinner"
      FROM jsonb_to_recordset(l->'bids') AS b("competitorName" text,"establishedInMorocco" boolean,status text,
        "beforeHtCentimes" bigint,"afterHtCentimes" bigint,"officialWinner" boolean);
  END LOOP;
  RETURN a;
END $$;
CREATE FUNCTION app.save_tender_pv(m jsonb, raw bytea, lots jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app.require_permission('tenders.manage');
  RETURN app._store_tender_pv(app.current_company_id(),m,raw,lots);
END $$;
CREATE FUNCTION app.import_tender_pv(m jsonb, raw bytea, lots jsonb) RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  SELECT app._store_tender_pv(NULL,m,raw,lots)
$$;
CREATE FUNCTION app.tender_pv_observations(cat text, low_pct integer)
RETURNS TABLE(ref text, org text, region text, estimate text, turnout int, eligible int, outliers int,
              financial int, mean double precision, second double precision)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app.require_permission('tenders.view');
  RETURN QUERY
    WITH current_lots AS (
      SELECT DISTINCT ON (a.portal_org,a.portal_ref,l.lot_no) l.id,a.portal_org,a.portal_ref,a.region_code,
        a.category,l.estimate_ht_centimes,l.audit
      FROM public.tender_pv_archives a JOIN public.tender_pv_lots l ON l.archive_id=a.id
      WHERE a.company_id IS NULL OR a.company_id=app.current_company_id()
      ORDER BY a.portal_org,a.portal_ref,l.lot_no,(a.company_id IS NOT NULL) DESC,a.id DESC
    ), bids AS (
      SELECT l.*,b.competitor_name,b.status,
        coalesce(b.after_ht_centimes,b.before_ht_centimes)::numeric/l.estimate_ht_centimes AS ratio
      FROM current_lots l LEFT JOIN public.tender_pv_bids b ON b.lot_id=l.id WHERE l.category=cat
        AND coalesce((l.audit->>'rankingApplicable')::boolean,true)
    ), observations AS (
      SELECT b.*, b.ratio BETWEEN low_pct/100.0 AND 1.2 AS inside FROM bids b
    )
    SELECT b.portal_ref,b.portal_org,b.region_code,b.estimate_ht_centimes::text,count(b.competitor_name)::int,
      count(*) FILTER (WHERE b.status='RETENUE' AND b.inside)::int,
      count(*) FILTER (WHERE b.status <> 'ECARTEE_TECHNIQUE' AND NOT b.inside)::int,
      count(*) FILTER (WHERE b.status <> 'ECARTEE_TECHNIQUE' AND b.ratio IS NOT NULL)::int,
      (avg(b.ratio) FILTER (WHERE b.status='RETENUE' AND b.inside))::double precision,
      (avg(b.ratio*b.ratio) FILTER (WHERE b.status='RETENUE' AND b.inside))::double precision
    FROM observations b GROUP BY b.id,b.portal_ref,b.portal_org,b.region_code,b.estimate_ht_centimes;
END $$;
ALTER FUNCTION app._store_tender_pv(uuid,jsonb,bytea,jsonb) OWNER TO app_owner;
ALTER FUNCTION app.save_tender_pv(jsonb,bytea,jsonb) OWNER TO app_owner;
ALTER FUNCTION app.import_tender_pv(jsonb,bytea,jsonb) OWNER TO app_owner;
ALTER FUNCTION app.tender_pv_observations(text,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._store_tender_pv(uuid,jsonb,bytea,jsonb), app.save_tender_pv(jsonb,bytea,jsonb),
  app.import_tender_pv(jsonb,bytea,jsonb), app.tender_pv_observations(text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_tender_pv(jsonb,bytea,jsonb), app.tender_pv_observations(text,integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.import_tender_pv(jsonb,bytea,jsonb) TO app_notice_importer;

-- A reviewed HT price must not silently become a TTC price when pasted into another tender.
-- Take the existing tenant-scoped lock before testing its basis and delegating to 0068.
CREATE FUNCTION app.tender_lines_import_reviewed(p_tender uuid,p_lot uuid,p_lines jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE t public.tenders; converted jsonb;
BEGIN
  PERFORM app.require_permission('tenders.manage');
  t := app._tender_locked(p_tender);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l WHERE l ? 'price_basis'
    AND (l->>'price_basis') IS DISTINCT FROM CASE WHEN t.prices_include_vat THEN 'TTC' ELSE 'HT' END) THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL='tender_price_basis_mismatch';
  END IF;
  SELECT jsonb_agg((CASE WHEN jsonb_typeof(l->'quantity')='string'
    THEN jsonb_set(l,'{quantity}',to_jsonb((l->>'quantity')::numeric)) ELSE l END) - 'price_basis' ORDER BY pos)
    INTO converted FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS rows(l,pos);
  RETURN app.tender_lines_import(p_tender,p_lot,coalesce(converted,'[]'::jsonb));
END $$;
ALTER FUNCTION app.tender_lines_import_reviewed(uuid,uuid,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tender_lines_import_reviewed(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tender_lines_import_reviewed(uuid,uuid,jsonb) TO app_user;

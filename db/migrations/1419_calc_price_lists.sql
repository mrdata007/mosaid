-- 1419: Calculateur de devis, phase 2c: supplier price lists (architecture 2026-12-05 3.3 / 3.4 and the OSS research addendum:
-- « several switchable price libraries per calculation + supplier list import with column mapping »). AFTER THE RELEASE.
--
-- A price list is the company's OWN dated snapshot of a supplier's printed prices: « Liste <fournisseur> <date> »,
-- source = the file it came from. Rows: reference, designation, unit, unit price HT (hidden money), VAT rate, row supplier, row date.
-- Importing the same supplier on the same day again updates the rows by reference; another date makes a new list; old lists are
-- kept (never deleted). The rows reach the lines of a calculation only by one tap on a line of the same unit (the price is then
-- a dated snapshot on the line, cost_source 'library', reference 'pl:<row>'); nothing is ever applied silently.
-- Which list a calculation looks at is a per-calculation choice (calc_price_list_choice, keyed by the calculation's root so every
-- version shares it); it is a preference, not content, so it does not bump the revision.
--
-- Rights: calc.price only (prices are money; never on an AI channel: the calc wall). No privilege for app_user on any of these
-- tables (1401 pattern): every read and write goes through the app.calc_price_list* definer functions (1420).
-- The import itself runs through the existing Excel / CSV importer (api/src/imports, target `calc_price_list`, data.import +
-- calc.price): the target only calls the ops below. Its replay keys are recorded under the new import_refs entity
-- 'calc_price_list_row'.

CREATE TABLE public.calc_price_lists (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  supplier    text NOT NULL CHECK (btrim(supplier) <> '' AND length(supplier) <= 120),
  list_date   date NOT NULL,
  name        text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  -- the file the prices came from (the latest import into this list)
  source_file text CHECK (source_file IS NULL OR length(source_file) <= 200),
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);
-- one list per supplier and day: the same day again is the same list (re-import by reference)
CREATE UNIQUE INDEX calc_price_lists_supplier_date_uq ON public.calc_price_lists (company_id, lower(btrim(supplier)), list_date);

CREATE TABLE public.calc_price_list_rows (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  list_id            uuid NOT NULL,
  -- the supplier's reference as printed (NULL when the file has none: the designation then identifies the row)
  ref                text CHECK (ref IS NULL OR length(ref) <= 60),
  -- the row's identity inside its list, computed by the API (contract priceListRefKey): re-import matches on it
  ref_key            text NOT NULL CHECK (btrim(ref_key) <> '' AND length(ref_key) <= 80),
  designation        text NOT NULL CHECK (btrim(designation) <> '' AND length(designation) <= 300),
  unit               text CHECK (unit IS NULL OR (btrim(unit) <> '' AND length(unit) <= 20)),
  -- hidden money: unit price HT in centimes (read only with calc.price)
  unit_cost_centimes bigint NOT NULL CHECK (unit_cost_centimes BETWEEN 0 AND 1000000000000),
  vat_rate_bp        integer CHECK (vat_rate_bp IS NULL OR vat_rate_bp BETWEEN 0 AND 10000),
  supplier           text CHECK (supplier IS NULL OR length(supplier) <= 120),
  price_date         date,
  -- +1 each time a re-import changes the row (replay keys of the importer include it: A -> B -> A -> B never meets an old key)
  version            integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (list_id, ref_key),
  FOREIGN KEY (company_id, list_id) REFERENCES public.calc_price_lists (company_id, id)
);

-- Which list a calculation looks at (all versions of a calculation share it).
CREATE TABLE public.calc_price_list_choice (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  root_id    uuid NOT NULL,
  list_id    uuid NOT NULL,
  chosen_by  uuid NOT NULL,
  chosen_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, root_id),
  FOREIGN KEY (company_id, root_id) REFERENCES public.calc_estimates (company_id, id),
  FOREIGN KEY (company_id, list_id) REFERENCES public.calc_price_lists (company_id, id),
  FOREIGN KEY (company_id, chosen_by) REFERENCES app.company_record_actors (company_id, user_id)
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['calc_price_lists', 'calc_price_list_rows', 'calc_price_list_choice'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user', t);
    -- the company term only (no app_user privilege: the policy exists for the meta-tests, as 1401)
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()))',
                   t || '_select', t);
  END LOOP;
END $$;

-- The importer's replay keys have a new entity: one row of a supplier price list.
ALTER TABLE public.import_refs DROP CONSTRAINT import_refs_entity_check;
ALTER TABLE public.import_refs ADD CONSTRAINT import_refs_entity_check CHECK (entity IN (
  'customer', 'supplier', 'product', 'customer_invoice', 'supplier_bill',
  'employee', 'stock_opening', 'price_rule', 'tender_lines', 'calc_price_list_row'));

-- app.import_ref_claim (0195) restated from its body with the new entity: the record must be a row of the company's lists.
CREATE OR REPLACE FUNCTION app.import_ref_claim(p_job uuid, p_entity text, p_key text, p_target_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v public.import_jobs;
    v_found boolean;
  BEGIN
    PERFORM app.require_permission('data.import');
    v_company := app.current_company_id();
    IF p_entity IS NULL OR p_entity NOT IN ('customer', 'supplier', 'product', 'customer_invoice', 'supplier_bill',
                                             'employee', 'stock_opening', 'price_rule', 'tender_lines', 'calc_price_list_row')
       OR p_key IS NULL OR btrim(p_key) = '' OR length(p_key) > 200 OR p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT j.* INTO v FROM public.import_jobs j
     WHERE j.company_id = v_company AND j.id = p_job AND j.created_by = app.current_user_id();
    IF NOT FOUND OR NOT app.import_job_visible(v.target) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._import_is_open(v.status, v.created_at) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_found := CASE p_entity
      WHEN 'customer' THEN EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'supplier' THEN EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'product' THEN EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'customer_invoice' THEN EXISTS (SELECT 1 FROM public.invoices x
                                             WHERE x.company_id = v_company AND x.id = p_target_id AND x.kind = 'opening')
      WHEN 'supplier_bill' THEN EXISTS (SELECT 1 FROM public.supplier_invoices x
                                          WHERE x.company_id = v_company AND x.id = p_target_id AND x.kind = 'opening')
      WHEN 'employee' THEN EXISTS (SELECT 1 FROM public.employees x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'stock_opening' THEN EXISTS (SELECT 1 FROM public.stock_movements x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'price_rule' THEN EXISTS (SELECT 1 FROM public.price_list_rules x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'calc_price_list_row' THEN EXISTS (SELECT 1 FROM public.calc_price_list_rows x WHERE x.company_id = v_company AND x.id = p_target_id)
      ELSE EXISTS (SELECT 1 FROM public.tenders x WHERE x.company_id = v_company AND x.id = p_target_id)
    END;
    IF NOT v_found THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    BEGIN
      INSERT INTO public.import_refs (company_id, source, entity, external_ref, target_id, imported_by, job_id)
      VALUES (v_company, 'file', p_entity, p_key, p_target_id, app.current_user_id(), v.id);
    EXCEPTION WHEN unique_violation THEN
      RETURN false;
    END;
    RETURN true;
  END
  $$;

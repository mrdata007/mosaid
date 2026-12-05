-- 1401: Calculateur de devis, phase 1: the tables (architecture v2, 2.1, 3.2-3.4, 8.1). AFTER THE RELEASE.
--
-- One calculation = (optional groups ->) sections -> lines. A section is either a plain list of lines (mode 'lines') or
-- ONE priced unit with its breakdown (mode 'per_unit': a bordereau price with its sous-détail, cost = round(qty x unit
-- cost), the 0660 rule). Limits per calculation (writer): 60 groups, 500 sections, 2000 lines, 40 variables.
--
-- Rights: NO privilege for app_user on any calc table (like ai_drafts, 1310): every read and write goes through the
-- app.calc_* definer functions (1402-1405), which check calc.use / calc.price / calc.templates and refuse every AI
-- channel. So every money column (costs, rates, margins, prices, hints) is unreadable by app_user by construction; the
-- policies only state the company term (rls-meta). Company tables carry company_id and composite foreign keys; links to
-- SHIPPED rows (templates, libraries, library rows: company_id NULL, policy "no company, or mine", 0992 pattern) are
-- single-column keys checked by the writer ("the target has no company, or it is mine").
--
-- Stored state is draft / abandoned + frozen_at only; the status shown (devis fait, envoyé, gagné...) is computed from
-- the linked quote at read time (app._calc_status). A frozen calculation refuses every write for every role
-- (app.tg_calc_frozen, like the frozen budget of 0009); 1403 stamps frozen_at when the linked quote leaves draft.

-- ---------------------------------------------------------------------------------------------
-- 1. Shipped / shared rows: templates, reference tables, indicative prices
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.calc_templates (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid REFERENCES public.companies (id),
  key            text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  version        integer NOT NULL CHECK (version >= 1),
  name_fr        text NOT NULL CHECK (btrim(name_fr) <> '' AND length(name_fr) <= 160),
  name_ar        text NOT NULL CHECK (btrim(name_ar) <> '' AND length(name_ar) <= 160),
  industries     text[] NOT NULL CHECK (cardinality(industries) BETWEEN 1 AND 12 AND industries <@ ARRAY[
                   'negoce_distribution', 'btp_gros_oeuvre', 'btp_second_oeuvre', 'charpente_metallique', 'menuiserie',
                   'peinture', 'atelier_fabrication', 'transport_logistique', 'services', 'agroalimentaire',
                   'commerce_detail', 'commun']::text[]),
  picture        text NOT NULL CHECK (picture ~ '^[a-z][a-z0-9_]{0,39}$'),
  body           jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object'),
  source_key     text,
  source_version integer,
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX calc_templates_shipped_uq ON public.calc_templates (key, version) WHERE company_id IS NULL;
CREATE UNIQUE INDEX calc_templates_company_uq ON public.calc_templates (company_id, key, version) WHERE company_id IS NOT NULL;

CREATE TABLE public.calc_libraries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid REFERENCES public.companies (id),
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  name_fr    text NOT NULL CHECK (btrim(name_fr) <> ''),
  name_ar    text NOT NULL CHECK (btrim(name_ar) <> ''),
  -- [{key, label_fr, label_ar, unit}]
  columns    jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'array'),
  -- the published standard / maker catalogue the values come from (shipped rows: required)
  source     text CHECK (source IS NULL OR btrim(source) <> ''),
  CHECK (company_id IS NOT NULL OR source IS NOT NULL)
);
CREATE UNIQUE INDEX calc_libraries_shipped_uq ON public.calc_libraries (key) WHERE company_id IS NULL;
CREATE UNIQUE INDEX calc_libraries_company_uq ON public.calc_libraries (company_id, key) WHERE company_id IS NOT NULL;

CREATE TABLE public.calc_library_rows (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid REFERENCES public.companies (id),
  library_id         uuid NOT NULL REFERENCES public.calc_libraries (id),
  code               text NOT NULL CHECK (btrim(code) <> '' AND length(code) <= 40),
  family             text CHECK (family IS NULL OR length(family) <= 40),
  label_fr           text NOT NULL CHECK (btrim(label_fr) <> ''),
  label_ar           text NOT NULL CHECK (btrim(label_ar) <> ''),
  -- named numeric values as decimal text: {"kg_m": "22.4", "m2_m": "0.768"}
  "values"           jsonb NOT NULL CHECK (jsonb_typeof("values") = 'object'),
  source             text CHECK (source IS NULL OR btrim(source) <> ''),
  item_id            uuid,
  -- a company row may carry the company's own price (hidden: read only with calc.price)
  unit_cost_centimes bigint CHECK (unit_cost_centimes IS NULL OR unit_cost_centimes >= 0),
  CHECK (company_id IS NOT NULL OR (source IS NOT NULL AND unit_cost_centimes IS NULL AND item_id IS NULL)),
  -- MATCH SIMPLE: a shipped row (no company) carries no item, the key is not checked
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id)
);
CREATE UNIQUE INDEX calc_library_rows_shipped_uq ON public.calc_library_rows (library_id, code) WHERE company_id IS NULL;
CREATE UNIQUE INDEX calc_library_rows_company_uq ON public.calc_library_rows (company_id, library_id, code) WHERE company_id IS NOT NULL;

-- D6: indicative Moroccan prices, shipped only (no company). A row is shown only when it is 'published' with an amount,
-- a named source, a date, the second source it was checked against and a review date. Placeholder rows (the list Ali
-- reviews, amount NULL) are never shown. The engine never reads this table: a rate the company has not set is a gap.
CREATE TABLE public.calc_rate_hints (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rate_key        text NOT NULL UNIQUE CHECK (rate_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  kind            text NOT NULL CHECK (kind IN ('labour', 'machine', 'subcontract', 'transport', 'material', 'overhead', 'other')),
  label_fr        text NOT NULL CHECK (btrim(label_fr) <> ''),
  label_ar        text NOT NULL CHECK (btrim(label_ar) <> ''),
  unit            text NOT NULL CHECK (btrim(unit) <> ''),
  status          text NOT NULL DEFAULT 'placeholder' CHECK (status IN ('placeholder', 'published')),
  amount_centimes bigint CHECK (amount_centimes IS NULL OR amount_centimes > 0),
  source_label    text,
  source_date     date,
  checked_against text,
  review_by       date,
  CHECK (status = 'placeholder' OR (amount_centimes IS NOT NULL AND btrim(source_label) <> '' AND source_date IS NOT NULL
                                    AND btrim(checked_against) <> '' AND review_by IS NOT NULL))
);

-- ---------------------------------------------------------------------------------------------
-- 2. Company rate card and settings
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.calc_rates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  key             text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  kind            text NOT NULL CHECK (kind IN ('labour', 'machine', 'subcontract', 'transport', 'material', 'overhead', 'other')),
  label_fr        text NOT NULL CHECK (btrim(label_fr) <> '' AND length(label_fr) <= 120),
  label_ar        text NOT NULL CHECK (btrim(label_ar) <> '' AND length(label_ar) <= 120),
  unit            text NOT NULL CHECK (btrim(unit) <> '' AND length(unit) <= 20),
  amount_centimes bigint NOT NULL CHECK (amount_centimes BETWEEN 0 AND 1000000000000),
  valid_from      date NOT NULL,
  origin          text NOT NULL CHECK (origin IN ('typed', 'indicative', 'import')),
  origin_date     date,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, key, valid_from),
  CHECK ((origin = 'indicative') = (origin_date IS NOT NULL)),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);

CREATE TABLE public.calc_settings (
  company_id             uuid PRIMARY KEY REFERENCES public.companies (id),
  default_mode           text NOT NULL DEFAULT 'margin' CHECK (default_mode IN ('margin', 'markup')),
  default_rate_bp        integer NOT NULL DEFAULT 0 CHECK (default_rate_bp BETWEEN 0 AND 100000),
  -- NULL = never set: app.calc_min_margin_bp() answers 1000 (10 %, Lead Q7); 0 = alert off
  min_margin_bp          integer CHECK (min_margin_bp IS NULL OR min_margin_bp BETWEEN 0 AND 10000),
  min_job_price_centimes bigint CHECK (min_job_price_centimes IS NULL OR min_job_price_centimes >= 0),
  price_rounding         integer NOT NULL DEFAULT 0 CHECK (price_rounding IN (0, 100, 1000, 10000)),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (default_mode = 'markup' OR default_rate_bp <= 9500)
);

-- ---------------------------------------------------------------------------------------------
-- 3. The calculation
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.calc_estimates (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  root_id            uuid NOT NULL,
  version            integer NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 999),
  revision           integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  title              text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 160),
  customer_id        uuid,
  template_key       text,
  template_version   integer,
  picture            text,
  origin             text NOT NULL DEFAULT 'calculateur' CHECK (origin IN ('calculateur', 'ventes', 'quote_copy')),
  state              text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'abandoned')),
  frozen_at          timestamptz,
  pricing_mode       text NOT NULL DEFAULT 'margin' CHECK (pricing_mode IN ('margin', 'markup')),
  discount_bp        integer NOT NULL DEFAULT 0 CHECK (discount_bp BETWEEN 0 AND 10000),
  price_rounding     integer NOT NULL DEFAULT 0 CHECK (price_rounding IN (0, 100, 1000, 10000)),
  vat_rate_bp        integer CHECK (vat_rate_bp IS NULL OR vat_rate_bp BETWEEN 0 AND 10000),
  customer_mode      text NOT NULL DEFAULT 'by_section' CHECK (customer_mode IN ('by_section', 'one_line')),
  customer_label     text CHECK (customer_label IS NULL OR (btrim(customer_label) <> '' AND length(customer_label) <= 300)),
  customer_unit      text CHECK (customer_unit IS NULL OR length(customer_unit) <= 20),
  customer_qty_from  text,
  key_unit           jsonb,
  rate_keys          text[] NOT NULL DEFAULT '{}',
  -- hidden money (definer reads with calc.price only)
  rate_bp            integer NOT NULL DEFAULT 0,
  target_ht_centimes bigint CHECK (target_ht_centimes IS NULL OR target_ht_centimes >= 0),
  cost_centimes      bigint,
  price_centimes     bigint,
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, root_id, version),
  CHECK ((pricing_mode = 'margin' AND rate_bp BETWEEN 0 AND 9500) OR (pricing_mode = 'markup' AND rate_bp BETWEEN 0 AND 100000)),
  CHECK (state = 'draft' OR frozen_at IS NULL),
  FOREIGN KEY (company_id, root_id) REFERENCES public.calc_estimates (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);
CREATE INDEX calc_estimates_company_idx ON public.calc_estimates (company_id, updated_at DESC);

CREATE TABLE public.calc_variables (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  estimate_id uuid NOT NULL,
  key         text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label_fr    text NOT NULL CHECK (btrim(label_fr) <> ''),
  label_ar    text NOT NULL CHECK (btrim(label_ar) <> ''),
  unit        text,
  value       numeric(18,6),
  position    integer NOT NULL CHECK (position BETWEEN 1 AND 40),
  PRIMARY KEY (estimate_id, key),
  FOREIGN KEY (company_id, estimate_id) REFERENCES public.calc_estimates (company_id, id)
);

CREATE TABLE public.calc_groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  estimate_id uuid NOT NULL,
  position    integer NOT NULL CHECK (position BETWEEN 1 AND 60),
  title       text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 160),
  UNIQUE (company_id, estimate_id, id),
  FOREIGN KEY (company_id, estimate_id) REFERENCES public.calc_estimates (company_id, id)
);

CREATE TABLE public.calc_sections (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  estimate_id         uuid NOT NULL,
  group_id            uuid,
  position            integer NOT NULL CHECK (position BETWEEN 1 AND 500),
  title               text NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 160),
  mode                text NOT NULL DEFAULT 'lines' CHECK (mode IN ('lines', 'per_unit')),
  price_no            text CHECK (price_no IS NULL OR length(price_no) <= 20),
  unit                text CHECK (unit IS NULL OR length(unit) <= 20),
  qty                 numeric(14,3) CHECK (qty IS NULL OR qty >= 0),
  customer_mode       text NOT NULL DEFAULT 'detail' CHECK (customer_mode IN ('detail', 'one_line', 'merged')),
  customer_unit       text CHECK (customer_unit IS NULL OR length(customer_unit) <= 20),
  customer_qty_from   text,
  vat_rate_bp         integer CHECK (vat_rate_bp IS NULL OR vat_rate_bp BETWEEN 0 AND 10000),
  -- hidden money
  rate_bp             integer CHECK (rate_bp IS NULL OR rate_bp BETWEEN 0 AND 100000),
  unit_cost_centimes  bigint,
  cost_centimes       bigint,
  unit_price_centimes bigint,
  price_centimes      bigint,
  UNIQUE (company_id, estimate_id, id),
  CHECK (mode = 'lines' OR qty IS NOT NULL),
  FOREIGN KEY (company_id, estimate_id) REFERENCES public.calc_estimates (company_id, id),
  FOREIGN KEY (company_id, estimate_id, group_id) REFERENCES public.calc_groups (company_id, estimate_id, id)
);

CREATE TABLE public.calc_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  estimate_id        uuid NOT NULL,
  section_id         uuid NOT NULL,
  position           integer NOT NULL CHECK (position BETWEEN 1 AND 2000),
  kind               text NOT NULL CHECK (kind IN ('material', 'labour', 'machine', 'subcontract', 'transport', 'other', 'percent')),
  cost_category      text NOT NULL CHECK (cost_category IN ('material', 'labour', 'subcontract', 'equipment', 'transport', 'overhead', 'other')),
  label              text NOT NULL CHECK (btrim(label) <> '' AND length(label) <= 300),
  unit               text CHECK (unit IS NULL OR length(unit) <= 20),
  item_id            uuid,
  -- single-column key: a shipped row has no company (3.3); the writer checks "no company, or mine"
  library_row_id     uuid REFERENCES public.calc_library_rows (id),
  rate_id            uuid,
  -- the template's rate key (« Soudeur »): the wizard's Tarifs step puts the company's rate on these lines
  rate_key           text CHECK (rate_key IS NULL OR rate_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  inputs             jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(inputs) = 'object'),
  input_labels       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(input_labels) = 'object'),
  ref_values         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(ref_values) = 'object'),
  qty_typed          numeric(14,3) CHECK (qty_typed IS NULL OR qty_typed >= 0),
  qty_formula        text CHECK (qty_formula IS NULL OR (btrim(qty_formula) <> '' AND length(qty_formula) <= 200)),
  -- where the quantity came from (source badge): typed, formula, paste, ai, quote_copy, template
  qty_origin         text NOT NULL DEFAULT 'typed' CHECK (qty_origin IN ('typed', 'formula', 'paste', 'ai', 'quote_copy', 'template')),
  waste_bp           integer NOT NULL DEFAULT 0 CHECK (waste_bp BETWEEN 0 AND 10000),
  step               numeric(9,3) CHECK (step IS NULL OR step > 0),
  publishes          text CHECK (publishes IS NULL OR publishes ~ '^[a-z][a-z0-9_]{0,39}$'),
  publishes_basis    text NOT NULL DEFAULT 'net' CHECK (publishes_basis IN ('net', 'gross')),
  percent_base       jsonb,
  qty_net            numeric(14,3) CHECK (qty_net IS NULL OR qty_net >= 0),
  qty                numeric(14,3) CHECK (qty IS NULL OR qty >= 0),
  error_code         text,
  error_detail       text,
  -- hidden money
  unit_cost_centimes bigint CHECK (unit_cost_centimes IS NULL OR unit_cost_centimes >= 0),
  cost_basis         integer NOT NULL DEFAULT 1 CHECK (cost_basis IN (1, 100, 1000)),
  cost_source        text CHECK (cost_source IS NULL OR cost_source IN ('typed', 'cmup', 'last_purchase', 'purchase_line',
                       'best_price', 'supplier_price', 'library', 'rate', 'indicative')),
  cost_source_at     timestamptz,
  cost_source_ref    text,
  percent_bp         integer CHECK (percent_bp IS NULL OR percent_bp BETWEEN 0 AND 100000),
  rate_bp            integer CHECK (rate_bp IS NULL OR rate_bp BETWEEN 0 AND 100000),
  cost_centimes      bigint,
  price_centimes     bigint,
  UNIQUE (company_id, estimate_id, id),
  CHECK ((kind = 'percent') = (percent_base IS NOT NULL)),
  CHECK (kind <> 'percent' OR (qty_typed IS NULL AND qty_formula IS NULL AND item_id IS NULL)),
  CHECK (qty_typed IS NULL OR qty_formula IS NULL),
  FOREIGN KEY (company_id, estimate_id) REFERENCES public.calc_estimates (company_id, id),
  FOREIGN KEY (company_id, estimate_id, section_id) REFERENCES public.calc_sections (company_id, estimate_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, rate_id) REFERENCES public.calc_rates (company_id, id)
);
CREATE INDEX calc_lines_estimate_idx ON public.calc_lines (estimate_id, section_id, position);
CREATE INDEX calc_lines_item_idx ON public.calc_lines (company_id, item_id) WHERE item_id IS NOT NULL;

-- One live link per version and per quote (detached_at NULL).
CREATE TABLE public.calc_quote_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  estimate_id uuid NOT NULL,
  quote_id    uuid NOT NULL,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  detached_at timestamptz,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, estimate_id) REFERENCES public.calc_estimates (company_id, id),
  FOREIGN KEY (company_id, quote_id) REFERENCES public.quotes (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);
CREATE UNIQUE INDEX calc_quote_links_estimate_live ON public.calc_quote_links (estimate_id) WHERE detached_at IS NULL;
CREATE UNIQUE INDEX calc_quote_links_quote_live ON public.calc_quote_links (quote_id) WHERE detached_at IS NULL;
CREATE INDEX calc_quote_links_quote_idx ON public.calc_quote_links (company_id, quote_id);

-- Hidden: which calculator section / line each quote line came from, with its cost (sums to the calculation cost).
CREATE TABLE public.calc_quote_line_map (
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  link_id       uuid NOT NULL,
  position      integer NOT NULL CHECK (position BETWEEN 1 AND 200),
  quote_line_id uuid NOT NULL,
  section_id    uuid,
  line_id       uuid,
  cost_centimes bigint NOT NULL,
  PRIMARY KEY (link_id, position),
  FOREIGN KEY (company_id, link_id) REFERENCES public.calc_quote_links (company_id, id)
);

CREATE TABLE public.calc_attachments (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  estimate_id uuid NOT NULL,
  document_id uuid NOT NULL,
  attached_by uuid NOT NULL,
  attached_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (estimate_id, document_id),
  FOREIGN KEY (company_id, estimate_id) REFERENCES public.calc_estimates (company_id, id),
  FOREIGN KEY (company_id, document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, attached_by) REFERENCES app.company_record_actors (company_id, user_id)
);

-- ---------------------------------------------------------------------------------------------
-- 4. Owner, RLS, no app_user privilege
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['calc_templates', 'calc_libraries', 'calc_library_rows', 'calc_rate_hints', 'calc_rates',
                           'calc_settings', 'calc_estimates', 'calc_variables', 'calc_groups', 'calc_sections', 'calc_lines',
                           'calc_quote_links', 'calc_quote_line_map', 'calc_attachments'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user', t);
  END LOOP;
  -- Company tables: the company term only (no app_user privilege: the policies exist for the meta-tests).
  FOREACH t IN ARRAY ARRAY['calc_rates', 'calc_settings', 'calc_estimates', 'calc_variables', 'calc_groups', 'calc_sections',
                           'calc_lines', 'calc_quote_links', 'calc_quote_line_map', 'calc_attachments'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()))',
                   t || '_select', t);
  END LOOP;
  -- Shared tables: shipped rows (no company) or mine (0992 pattern).
  FOREACH t IN ARRAY ARRAY['calc_templates', 'calc_libraries', 'calc_library_rows'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (company_id IS NULL OR company_id = (SELECT app.current_company_id()))',
                   t || '_select', t);
  END LOOP;
  -- calc_rate_hints: global, no company, no policy, no privilege (read through app.calc_rates_hints, calc.price).
END $$;

-- Audit: the pricing fields and state of a calculation, the rate card, library prices, templates, settings.
-- Lines / sections / groups / variables are the working document (NOT_AUDITED, db/test/audit.test.ts); every write
-- bumps the audited calculation's revision.
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.calc_estimates FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.calc_rates FOR EACH ROW EXECUTE FUNCTION app.audit_row();
-- shipped rows (no company) are repository data, versioned in git: only company rows are audited
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON public.calc_library_rows FOR EACH ROW WHEN (NEW.company_id IS NOT NULL) EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row_delete AFTER DELETE ON public.calc_library_rows FOR EACH ROW WHEN (OLD.company_id IS NOT NULL) EXECUTE FUNCTION app.audit_row();
-- shipped rows (no company) are repository data, versioned in git: only company rows are audited
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON public.calc_templates FOR EACH ROW WHEN (NEW.company_id IS NOT NULL) EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row_delete AFTER DELETE ON public.calc_templates FOR EACH ROW WHEN (OLD.company_id IS NOT NULL) EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.calc_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row('company_id');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.calc_quote_links FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Who may read the audit rows of these tables (money inside): calc.price.
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('calc_estimates', 'calc.price'),
  ('calc_rates', 'calc.price'),
  ('calc_library_rows', 'calc.price'),
  ('calc_templates', 'calc.use'),
  ('calc_settings', 'calc.price'),
  ('calc_quote_links', 'calc.use');

-- ---------------------------------------------------------------------------------------------
-- 5. Freeze guard: a frozen calculation refuses every write, for every role
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_calc_frozen() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_estimate uuid;
  BEGIN
    IF TG_TABLE_NAME = 'calc_estimates' THEN
      -- stamping frozen_at (NULL -> a time) is the freeze itself; anything on a frozen row is refused
      IF OLD.frozen_at IS NOT NULL THEN
        RAISE EXCEPTION 'calc_frozen';
      END IF;
      RETURN NEW;
    END IF;
    v_estimate := CASE WHEN TG_OP = 'DELETE' THEN OLD.estimate_id ELSE NEW.estimate_id END;
    IF EXISTS (SELECT 1 FROM public.calc_estimates e WHERE e.id = v_estimate AND e.frozen_at IS NOT NULL) THEN
      RAISE EXCEPTION 'calc_frozen';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.estimate_id IS DISTINCT FROM NEW.estimate_id
       AND EXISTS (SELECT 1 FROM public.calc_estimates e WHERE e.id = OLD.estimate_id AND e.frozen_at IS NOT NULL) THEN
      RAISE EXCEPTION 'calc_frozen';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END
  $$;
ALTER FUNCTION app.tg_calc_frozen() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_calc_frozen() FROM PUBLIC;

CREATE TRIGGER calc_estimates_frozen BEFORE UPDATE OR DELETE ON public.calc_estimates
  FOR EACH ROW EXECUTE FUNCTION app.tg_calc_frozen();
CREATE TRIGGER calc_variables_frozen BEFORE INSERT OR UPDATE OR DELETE ON public.calc_variables
  FOR EACH ROW EXECUTE FUNCTION app.tg_calc_frozen();
CREATE TRIGGER calc_groups_frozen BEFORE INSERT OR UPDATE OR DELETE ON public.calc_groups
  FOR EACH ROW EXECUTE FUNCTION app.tg_calc_frozen();
CREATE TRIGGER calc_sections_frozen BEFORE INSERT OR UPDATE OR DELETE ON public.calc_sections
  FOR EACH ROW EXECUTE FUNCTION app.tg_calc_frozen();
CREATE TRIGGER calc_lines_frozen BEFORE INSERT OR UPDATE OR DELETE ON public.calc_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_calc_frozen();
CREATE TRIGGER calc_attachments_frozen BEFORE INSERT OR UPDATE OR DELETE ON public.calc_attachments
  FOR EACH ROW EXECUTE FUNCTION app.tg_calc_frozen();

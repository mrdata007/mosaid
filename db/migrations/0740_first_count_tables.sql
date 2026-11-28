-- 0740: First count of an imported company (Mon Atelier pilot: products from Odoo, no stock movements, the owner
-- does not know the stock). The tables; the functions are 0741.
--
-- 1. stock_counts.area: the part of the catalogue a sheet was started for ("one area at a time" on the phone):
--    {category, codePrefix, search}, each NULL or a text. NULL area = the sheet was started for its whole
--    stock or for chosen items, as before. Display only; the lines are what counts.
-- 2. stock_count_lines.cost_flagged: the unit cost of a FIRST COUNT line (an item with no stock movement yet)
--    was not seen by someone allowed to see costs (counted by a person without costs.view, or no import cost
--    was found): "coût à vérifier". Not secret, so on the line.
-- 3. stock_count_line_costs: the unit cost (centimes, in the company's cost basis) a first-count line will be
--    opened at. A table of its own because stock_count_lines is readable with stock.view_movements: a cost is
--    read with costs.view only (RLS, as item_catalog_costs 0571), and its history too (audit_read_rules).
--    Written only by the count functions (0741). Frozen with the sheet (app.tg_posted_immutable 'lines').

ALTER TABLE public.stock_counts
  ADD COLUMN area jsonb CHECK (area IS NULL OR (jsonb_typeof(area) = 'object' AND octet_length(area::text) <= 4096));

ALTER TABLE public.stock_count_lines
  ADD COLUMN cost_flagged boolean NOT NULL DEFAULT false;

CREATE TABLE public.stock_count_line_costs (
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  count_id           uuid NOT NULL,
  line_id            uuid NOT NULL,
  unit_cost_centimes bigint NOT NULL CHECK (unit_cost_centimes BETWEEN 0 AND 1000000000000),
  -- 'import': the Odoo / catalogue cost put in at the start; 'typed': changed on the sheet by a costs.view user.
  source             text NOT NULL CHECK (source IN ('import', 'typed')),
  -- The company's cost basis when the cost was put in (prefill or typed). The post refuses a counted first-count
  -- line whose basis is no longer the company's (the owner switched HT/TTC mid-count): the cost must be retyped.
  basis              app.cost_basis NOT NULL,
  PRIMARY KEY (company_id, line_id),
  FOREIGN KEY (company_id, count_id) REFERENCES public.stock_counts (company_id, id),
  FOREIGN KEY (company_id, line_id) REFERENCES public.stock_count_lines (company_id, id) ON DELETE CASCADE
);
CREATE INDEX stock_count_line_costs_count_idx ON public.stock_count_line_costs (company_id, count_id);

CREATE TRIGGER stock_count_line_costs_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.stock_count_line_costs
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'stock_counts', 'count_id', 'draft');

ALTER TABLE public.stock_count_line_costs OWNER TO app_owner;
ALTER TABLE public.stock_count_line_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stock_count_line_costs FROM PUBLIC;
GRANT SELECT ON public.stock_count_line_costs TO app_user;
CREATE POLICY stock_count_line_costs_select ON public.stock_count_line_costs FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('costs.view'))
         AND EXISTS (SELECT 1 FROM public.stock_counts c WHERE c.company_id = stock_count_line_costs.company_id AND c.id = stock_count_line_costs.count_id));
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.stock_count_line_costs
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('line_id');
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES ('stock_count_line_costs', 'costs.view');

-- The area pickers read the item's category (items.category, 0571, else the Odoo category kept by the importer).
CREATE INDEX IF NOT EXISTS items_company_category_idx ON public.items (company_id, category) WHERE category IS NOT NULL;

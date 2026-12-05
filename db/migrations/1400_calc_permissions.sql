-- 1400: Calculateur de devis / حاسبة التكلفة التقديرية, phase 0 (pre-wiring): the three permission codes.
-- Architecture C:\dev\erp-data\reviews\arch-estimation-engine-2026-12-05.md (v2), 4.4. AFTER THE RELEASE: not merged,
-- not deployed.
--
--   calc.use        open the app, create calculations, type measures / quantities / labels, pick items, reference rows
--                   and rates BY NAME. Sees no cost, no margin, no price (the métreur).
--   calc.price      see and edit unit costs, rates, margins, prices; make the quote (with sales.manage).
--                   Requires calc.use, purchase_prices.view, sale_prices.view and stock_value.view (the CMUP is stock value;
--                   Fable review B3, lead decision 2026-12-05). Deliberately NOT wages.view: labour rates
--                   here are typed rate cards per trade, not people's pay.
--   calc.templates  formulas beyond the three common shapes, company templates, reference tables (phase 2 editors).
--
-- None is shop-safe, none is connector-safe (an AI connector never gets them, owner included). Owner only by default
-- (Lead Q2): no template role row, so only the owner (who holds every code) has them until the CEO ticks them on a role
-- (db/src/permissions.ts OWNER_ONLY_BY_DEFAULT). Every plan (D10): core module, no plan or pack gate.

INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('calc.use', ARRAY[]::text[], false, false),
  ('calc.price', ARRAY['calc.use', 'purchase_prices.view', 'sale_prices.view', 'stock_value.view'], false, false),
  ('calc.templates', ARRAY['calc.price'], false, false);

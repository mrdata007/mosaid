-- New plan prices (owner decision 2026-12-13), DH HT per month: Atelier 249 -> 299, Pro 499 -> 799, Marches 899 -> 1 499.
-- Yearly = 10 months billed for 12: 2 990 / 7 990 / 14 990. Quarterly = 3 x monthly (computed by app._subscription_price_centimes
-- from price_month_dh, 1391). Only the grid changes: amounts already stored on existing subscription payments and invoices are untouched.
UPDATE public.plan_tiers SET price_month_dh = 299,  price_year_dh = 2990  WHERE code = 'atelier';
UPDATE public.plan_tiers SET price_month_dh = 799,  price_year_dh = 7990  WHERE code = 'pro';
UPDATE public.plan_tiers SET price_month_dh = 1499, price_year_dh = 14990 WHERE code = 'marches';

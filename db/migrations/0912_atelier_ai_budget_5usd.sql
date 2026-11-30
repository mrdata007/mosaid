-- Atelier monthly AI budget 4 -> 5 USD (Ali 2026-11-30, docs/pricing-strategy-analysis.md risk 1).
-- Each document read reserves a 0.60 USD worst case, so a 4 USD cap could not always cover the plan's own
-- 100 documents ((4 - 0.60) / 0.0345 = about 98.6). Pro (12 USD), Marches (24 USD) and the extra packs (4 USD) are unchanged.
-- The budget is read live from public.plan_tiers by app._ai_limit (0422, restated in 0550): no per-company copy exists.
-- public.ai_budgets only holds staff-set overrides (app.admin_set_ai_budget, 0140) and is deliberately not touched.
UPDATE public.plan_tiers
   SET monthly_ai_budget_micro_usd = 5000000
 WHERE code = 'atelier';

# READY — Pricing Plans (`gemini/plans`)

Branch: `gemini/plans` (cut from `origin/main` @ `08b07cf`).
Implements the decided pricing grid from `docs/business/grille-tarifaire-2026-11-21.md` across SQL, `@erp/contract`, customer/admin APIs, and the web/admin UI.

## What Is Enforced (SQL + API + Web)

1. **Plan tiers stored as data (`public.plan_tiers` + `companies.plan_tier`)**:
   - `atelier`: 5 personal logins, 100 AI documents/month, 5 USD (`5_000_000` micro-USD, raised from 4 USD by migration `0912`) AI budget cap.
   - `pro` (default for existing & newly created companies): 12 personal logins, 300 AI documents/month, 12 USD (`12_000_000` micro-USD) AI budget cap.
   - `marches`: 25 personal logins, 600 AI documents/month, 24 USD (`24_000_000` micro-USD) AI budget cap.
   - Existing trial states (`trial` -> `read_only` -> `blocked` / `active` / `locked` from `0060`) remain untouched and orthogonal.
   - Downgrades never delete data or deactivate existing logins.

2. **Personal login limits (`0421`, SQL + API)**:
   - `app.create_member` and `app.set_member_active(..., true)` lock the company row and enforce `app._plan_active_logins(company) < max_logins`, raising `login_limit_reached` (`409` in API, French message in Paramètres).
   - Shared shop accounts (`is_shop_account = true`) are excluded from the personal login count.
   - Deactivating a member is always allowed; existing logins above a downgraded cap keep working while creating/reactivating beyond the cap is refused.

3. **Monthly AI document quota & plan-tied USD budget cap (`0422`, SQL + Inbox reader)**:
   - `app._ai_limit(company)` falls back to `plan_tiers.monthly_ai_budget_micro_usd + extra_packs * extra_pack_budget_micro_usd` when no explicit `public.ai_budgets` override row exists.
   - `intake.read_reserve` enforces the monthly AI document quota (`monthly_ai_docs + extra_ai_docs`) under a per-company advisory lock; when reached, marks the item `status = 'not_read', check_reason = 'ai_doc_quota'` and returns `outcome = 'ai_doc_quota'` (clear French message in `web/src/i18n/fr/inbox.json`).

4. **Module gating (`0420` + `contract/src/ops/plan.ts` + `api/src/executor.ts` + `api/src/registry/core.ts`)**:
   - `me.permissions` filters out `app.plan_excluded_codes()` alongside `app.construction_pack_codes()` so gated apps and menus are automatically hidden in the web shell without duplicating the construction pack switch.
   - `applyPlanModuleGate` in `api/src/executor.ts` (invoked in both `enterAsCaller` and `runBatch`) refuses any op whose module requires a higher tier with `403 plan_module_locked` before its SQL runs:
     - **Atelier**: sales, purchases, stock, contacts, documents, inbox, imports, accounting/payments/cash, auth/settings, connectors.
     - **Pro**: + manufacturing (`products.*`, `runs.*`, `steps.*`, `usages.*`, `shopfloor.*`), construction sites (`chantiers.*`, `project_lots.*`, `site_requests.*`, `site_stock.*`), timekeeping (`attendance.*`, `workers.propose/proposals/accept/reject`), wholesale (`price_lists.*`, `price_list_rules.*`, `customer_prices.*`, `discount_limits.*`, `prices.*`, `barcodes.*`, `packagings.*`, `delivery_zones.*`, `rep.*`, `rep_scopes.*`, `delivery_returns.*`, `instruments.*`, `bank_deposits.*`, `customers.set_price_list/set_credit/set_credit_hold/set_salesperson/set_visit`, `items.find_by_code/packaging`), CRM (`opportunities.*`, `crm_stages.*`, `crm_tags.*`, `crm_lost_reasons.*`), projects/timesheets (`projects.*`, `project_tags.*`, `tasks.*`, `task_stages.*`, `timesheets.*`).
     - **Marchés**: + public tenders, contracts, décomptes, recommendations, tender AI (`tenders.*`, `contracts.*`, `decomptes.*`, `marches_reco.*`, `ai_proposals.*`, `tender_notices.*`, `guarantees.*`, `company_qualifications.*`, `ai.tender_read_begin`, `ai.tender_go_begin`, etc., plus Marchés check subjects, chatter record types, and `tender_lines` import target).

5. **Extra 100-document packs & staff-only admin controls (`0423`, `api/src/admin/`, `web/src/admin/`)**:
   - Only Mosaid staff (`exploitation` or `admin` role) can change a company's plan tier (`POST /admin/v1/companies/:id/plan-tier` -> `staff.set_plan_tier_once`) or add extra 100-doc packs (`POST /admin/v1/companies/:id/ai-doc-pack` -> `staff.add_ai_doc_pack_once`).
   - Every change is replay-safe (`clientEventId`), requires a written reason (10–500 chars), and is recorded in `staff.audit_log`, `public.company_plan_tier_events` / `public.company_ai_doc_packs`, and `public.audit_log`.
   - `admin.mosaid.ma` company page displays `Formule`, `Connexions (used / max)`, and `Documents IA ce mois (used / quota)` and exposes `"Changer la formule"` and `"Ajouter 100 documents IA"` toolbar actions.

6. **Customer Paramètres (`plan.summary` + `web/src/apps/parametres/general.tsx`)**:
   - Read-only `PlanSection` displays current plan (`Formule Atelier / Pro / Marchés`), logins used out of limit, AI documents read this month out of quota (noting extra packs if any), and a `"Changer de formule"` link (`mailto:contact@mosaid.ma`). No online payment or self-service plan mutation.

## Migrations Added (`0420`–`0423`)

- `db/migrations/0420_pricing_plans.sql` — `plan_tiers` data table, `companies.plan_tier DEFAULT 'pro'`, `company_ai_doc_packs`, `company_plan_tier_events`, `app.company_plan_tier()`, `app.plan_excluded_codes()`, `app._plan_extra_ai_packs()`, `app._plan_active_logins()`, `app._plan_used_ai_docs()`, `app.plan_summary()`, `app.admin_set_plan_tier()`, `app.admin_add_ai_doc_pack()`.
- `db/migrations/0421_plan_login_limit.sql` — restates `app.create_member` and `app.set_member_active` to enforce `max_logins` on personal logins (`login_limit_reached`).
- `db/migrations/0422_plan_ai_quota_and_budget.sql` — ties `app._ai_limit` default to plan tier + extra packs; enforces monthly AI document quota (`ai_doc_quota`) in `intake.read_reserve`.
- `db/migrations/0423_staff_plan_tier_and_packs.sql` — updates `staff.companies_list` and `staff.company_get` with plan/login/AI-doc fields; adds `staff.set_plan_tier_once` and `staff.add_ai_doc_pack_once`.

*(Note: `0500_rep_scope_once.sql` remains the highest-numbered migration on `main`, so `api/test/health.test.ts` passes untouched.)*

## Verification & Test Numbers

- **Typechecks**: `tsc --noEmit` passed with 0 errors across `contract/`, `db/`, `api/`, and `web/`.
- **Web Lint & Builds**: `npm run lint`, `npm run build` (197.9 kB / 250 kB budget, `no-admin-in-app` clean), and `npm run build:admin` (no customer API string) all passed.
- **`contract` suite**: 26/26 files, 228/228 tests passed.
- **`db` touched suites**: 8/8 files, 138/138 tests passed (`pricing-plans.test.ts` 5/5, `rls-meta.test.ts` 7/7, `audit.test.ts` 9/9, `staff-core.test.ts` 31/31, `staff-reads.test.ts` 17/17, `staff-writes.test.ts` 20/20, `staff-onboarding.test.ts` 10/10, `inbox-reader.test.ts` 12/12, plus `ai-usage.test.ts` checked).
- **`api` touched suites**: 10/10 files, 128/128 tests passed (`pricing-plans.test.ts` 3/3, `setup-ops.test.ts` 26/26, `registry-meta.test.ts` 7/7, `health.test.ts` 5/5, `plan-trial.test.ts` 10/10, `construction-pack.test.ts` 12/12, `admin-reads.test.ts` 11/11, `admin-writes.test.ts` 17/17, `admin-auth.test.ts` 25/25, `admin-onboarding.test.ts` 12/12).
- **`web` touched suites**: 26/27 files, 304/305 tests passed (`parametres`, `admin`, `i18n`, `shell`, including new `plan-section.test.tsx` and `plan-actions.test.tsx`). The single failure (`src/admin/__tests__/demo.test.tsx:178`) is the pre-existing VM Node 24 ICU tzdata quirk for `2026-11-20T23:30:00Z` Casablanca DST, unrelated to this branch.

## Open Questions

1. **Read-only credit checks on Atelier**: `customers.exposure`, `customers.credit_colour`, `customers.credit_check`, and `customers.credit_hold` remain callable on `atelier` because quote/order/customer screens query them passively, while all wholesale/credit configuration & write ops (`customers.set_credit`, `customers.set_credit_hold`, `customers.set_price_list`, `price_lists.*`, `discount_limits.*`, etc.) are gated to `pro`. If you also want the read-only credit queries gated to `pro`, the customer/quote UI components should first guard those `useOp` calls with `granted.has('credit.manage')`.
2. **Arabic i18n keys**: `web/src/i18n/fr/*.json` was updated with all new French strings; if `gemini/arabic-app` is merged alongside this branch, the new `parametres` / `inbox` / `views` / `admin` plan keys will need Arabic counterparts in `web/src/i18n/ar/*.json`.

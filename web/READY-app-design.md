# READY — Mosaid Web App Redesign & Said Chat Box (`gemini/app-design`)

**Date:** 2026-11-21  
**Branch:** `gemini/app-design` (merged with latest `main` at `aab6d55`)  
**Design Plan:** [web/DESIGN-PLAN.md](DESIGN-PLAN.md)  
**Scope:**
- **Part 1 — Premium Look (`web/`):** Visual polish to Linear / Pennylane / Qonto / Stripe Dashboard level, Premium Home screen with company name + permission-gated key figures, unified button/badge/table/form tokens across light & dark, FR & AR RTL, zero new npm packages.
- **Part 2 — Said Chat Box (`db/`, `contract/`, `api/`, `deploy/`, `web/`):** Floating text chat box with Said backed by Gemini (`SAID_CHAT=off|fake|gemini`, OFF by default), reusing the exact 9 read-only tools from voice chat under the caller's own rights in a `READ ONLY` transaction (`pinVerifiedAt = null`), owner + admins only, `ai_usage` + per-user rate limits (30/hr, 200/day), zero conversation text stored on server, streaming SSE + Stop button, lazy-loaded under the 250 kB first-load budget.

---

## 1. What Changed

### Part 1 — Premium Look & Navigation (`web/`)
- **Mosaid Design Tokens (`web/src/styles/tokens.css`, `brand-map.css`, `odoo-metrics.css`, `base.css`, `fonts.css`):**
  - **Archivo** variable font (reusing `landing/fonts/archivo-latin-var.woff2`) + **IBM Plex Sans Arabic** for Arabic; tight type scale, tabular numerals, crisp `1px` borders, subtle layered floating shadows (`--mo-e-2`, `--mo-e-3`) only on floating layers (dialogs, menus, floating chat), smooth `150ms–200ms` transitions respecting `prefers-reduced-motion`.
  - Full **Light & Dark mode** (`[data-theme="dark"]`, WCAG AA) with User Menu toggle (`web/src/lib/theme.ts`).
  - Arabic RTL layout & typography (`:lang(ar)` zero letter-spacing, no uppercase, comfortable `1.65` line-height, `.mo-mirror` icon flipping, logical CSS properties everywhere).
- **Premium Home Screen (`web/src/shell/HomeGrid.tsx`, `home-ops.ts`, `shell.css`, `fr/shell.json`):**
  - Displays the **company name** (`me.company`) eyebrow pill above the warm greeting (`Bonjour, {name}`) and pill quick-search bar (`Ctrl K`).
  - Shows **3–4 permission-gated key figure cards** (Caisse aujourd'hui, Factures impayées, Factures fournisseurs, Tâches du jour) with loading skeletons, Moroccan `DH` formatting, and direct navigation links.
- **Consistency Pass:**
  - Unified button system in `web/src/views/states/states.css`: `.o-btn--primary`, `.o-btn--secondary`, `.o-btn--quiet`, `.o-btn--danger`.
  - `Empty` state (`states.tsx`) supports a short line + one clear primary action button.
  - Replaced light/dark-breaking `color-mix(..., white/black)` badge overrides in `marches.css` and hardcoded Bootstrap hex colours in `wholesale.css` with Mosaid design tokens; removed non-floating hover shadow in `accueil.css`.
- **Navigation Upgrade (`Navbar.tsx`, `HomeGrid.tsx`, `shell.css`):**
  - Visible Back button (`← Retour` desktop / `44×44px` `←` phone, flipped in RTL) + always-reachable Home (`⊞ Accueil`) button on every screen.

### Part 2 — Said Chat Box (`db/`, `contract/`, `api/`, `deploy/`, `web/`)
- **Database (`db/migrations/0430_said_chat.sql`):**
  - Adds `public.said_chat_turns` with RLS, extends `public.ai_usage` (`task = 'said_chat'`, `said_turn_id`), updates `app._ai_worst_case` & `app._ai_committed`.
  - Adds `app._said_chat_allowed` (`app.is_owner() OR app.has_permission('users.manage')`, excludes shop accounts & shop/connector devices), `app.said_chat_status`, `app.said_chat_begin` (per-user advisory lock for 30/hr & 200/day rate limits + company AI budget lock), `auth.said_chat_finish_by_token`, and `auth.said_tool_begin`/`auth.said_tool_end` (`vendor = 'mosaid_chat'`, `args_summary = NULL` — zero text stored).
- **Contract (`contract/src/ops/said-chat.ts`, `ai.ts`, `index.ts`):**
  - Defines `saidChatStatus`, internal `saidChatBegin`, `SaidChatAskBody`, and extends `aiUsageSummary` task enum with `'said_chat'`.
- **API (`api/src/said-chat/{prompt,tools,model,routes}.ts`, `registry/said-chat.ts`, `config.ts`, `errors.ts`, `server.ts`):**
  - `SAID_CHAT=off|fake|gemini` (OFF by default; `fake` refused in production/`COOKIE_SECURE=true`; `gemini` requires `GEMINI_API_KEY` server-side only).
  - `POST /v1/said-chat/ask` streams SSE (`meta`, `status`, `tool`, `delta`, `done`, `error`) using the exact 9 read-only tools from `api/src/voice-chat/tools.ts`, running with caller's own rights in a `READ ONLY` transaction (`pinVerifiedAt = null`), wrapping tool outputs as `untrusted_data` (prompt-injection guard), refusing write requests (explaining PIN in Mosaid), and logging zero conversation text.
- **Deploy (`deploy/mosaid.env.example`, `deploy/docker-compose.prod.yml`):**
  - Added `SAID_CHAT=off` (and optional limit env vars) to both `mosaid.env.example` and the `api` service environment in `docker-compose.prod.yml`.
- **Web (`web/src/shell/SaidChatMount.tsx`, `said-chat-op.ts`, `web/src/said-chat/{SaidChatBox.tsx,said-chat.css}`, `i18n/{fr,ar}/saidChat.json`, `i18n/ns/saidChat.ts`):**
  - Floating bottom-corner `Said` button (`inset-inline-end`, flips automatically in AR RTL), shown only to owner/admins when `SAID_CHAT` is enabled.
  - Lazy-loaded panel (`3.4 kB` gzip lazy chunk) with SSE streaming, `"Said réfléchit…"` / `"سعيد يفكر…"` status pill, Stop button (`AbortController`), short in-tab history only (gone on reload, zero browser storage), Moroccan Western digits, and clear FR/AR budget-exceeded & rate-limit messages.

---

## 2. Verification & Test Numbers

| Check | Result | Notes |
|---|---|---|
| `npm run typecheck` (monorepo) | **PASS (0 errors)** | Checked `db`, `contract`, `api`, `web`, `knowledge` |
| `npm --prefix contract test` | **PASS — 228 / 228** | Includes `said_chat.status` & `aiUsageSummary` schema checks |
| `db` tests (`rls-meta`, `said-chat`, `voice-chat`) | **PASS — 45 / 45** | `rls-meta` 7/7, `said-chat` 6/6, `voice-chat` 32/32 |
| `api` tests (`registry-meta`, `said-chat`) | **PASS — 17 / 17** | `registry-meta` 7/7, `said-chat` 10/10 (fake model: roles, write refusal, budget 409, rate limit 429, prompt-injection guard, zero text stored, `SAID_CHAT=off` 404) |
| `web` tests (`saidChat`, `no-mad`, `no-token-storage`, `lazy-ns`, `styles`, `lint-rules`, `bundle-budget`, `no-admin-in-app`) | **PASS — 100%** | `saidChat.test.tsx` 3/3, `no-mad` 2/2, `no-token-storage` 2/2, `lazy-ns` 45/45, `styles` 6/6, `lint-rules` 5/5 |
| `npm --prefix web run lint` (`oxlint` + `stylelint`) | **PASS (0 warnings, 0 errors)** | Logical properties, token-only CSS, no JSX literals enforced |
| `npm --prefix web run build` + bundle budget | **PASS — 200.7 kB gzip** | Well under **250.0 kB** first-load budget (`SaidChatBox` lazy-loaded at 3.4 kB gzip); `no-admin-in-app` clean across 201 files |
| Playwright E2E (`smoke.spec.ts`, `shell.spec.ts`, desktop + phone) | **PASS — 15 / 15** (3 platform-skipped) | Visual baselines updated after inspecting screenshots |

---

## 3. Screenshots (`test-reports/app-design/`)

Captured across **9 screens × 2 viewports (desktop, phone) × 2 directions (FR LTR, AR RTL)**:

| # | Screen | Before (`test-reports/app-design/before/`) | After (`test-reports/app-design/after/`) |
|---|---|---|---|
| 1 | Premium Home (company name + 4 KPIs + app grid + Said FAB) | `01-home-{desktop,phone}-{fr,ar}.png` | `01-home-{desktop,phone}-{fr,ar}.png` |
| 2 | List — Ventes › Devis (`/a/ventes/devis`) | `02-list-{desktop,phone}-{fr,ar}.png` | `02-list-{desktop,phone}-{fr,ar}.png` |
| 3 | Quote Form (`/a/ventes/devis/:id`) | `03-quote-{desktop,phone}-{fr,ar}.png` | `03-quote-{desktop,phone}-{fr,ar}.png` |
| 4 | Invoice Form (`/a/ventes/factures/:id`) | `04-invoice-{desktop,phone}-{fr,ar}.png` | `04-invoice-{desktop,phone}-{fr,ar}.png` |
| 5 | Stock (`/a/inventaire/stock`) | `05-stock-{desktop,phone}-{fr,ar}.png` | `05-stock-{desktop,phone}-{fr,ar}.png` |
| 6 | Tenders (`/a/marches/appels-offres?view=list`) | `06-tenders-{desktop,phone}-{fr,ar}.png` | `06-tenders-{desktop,phone}-{fr,ar}.png` |
| 7 | Settings (`/a/parametres/general`) | `07-settings-{desktop,phone}-{fr,ar}.png` | `07-settings-{desktop,phone}-{fr,ar}.png` |
| 8 | PIN Step-Up Dialog (`StepUpDialog`) | `08-pin-dialog-{desktop,phone}-{fr,ar}.png` | `08-pin-dialog-{desktop,phone}-{fr,ar}.png` |
| 9 | Said Chat Box (open panel, streaming Q&A, FR LTR & AR RTL) | — *(new feature)* | `09-said-chat-{desktop,phone}-{fr,ar}.png` |

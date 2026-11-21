# READY — Mosaid Web App Redesign (`gemini/app-design`)

**Date:** 2026-11-21  
**Branch:** `gemini/app-design` (branched from `main` at `aab6d55`)  
**Design Plan:** [web/DESIGN-PLAN.md](DESIGN-PLAN.md)  
**Scope:** `web/` only (zero server, migration, or package changes).

---

## 1. What Changed

- **Mosaid Design Tokens (`web/src/styles/tokens.css`, `brand-map.css`, `odoo-metrics.css`, `base.css`, `fonts.css`):**
  - Switched typography to **Archivo** variable font (reusing `landing/fonts/archivo-latin-var.woff2`, zero new packages, zero external downloads) + **IBM Plex Sans Arabic** for Arabic.
  - Replaced legacy Odoo-17 `#017e84` teal and heavy 6-layer grey shadows with Mosaid Indigo (`#3B2BF5`), Deep Mosaid Indigo top bar (`#1C1466`), cool-paper ground (`#EEEEF4`), borders-first surfaces (`1px solid #D9DAE6`), and landing-aligned radii (`6 / 8 / 14 / 18 / 999px`).
  - Added full **Light & Dark mode** tokens (`[data-theme="dark"]`, WCAG AA verified) with an opt-in **Mode sombre / Mode clair** toggle in the User Menu (`web/src/lib/theme.ts`).
  - Enforced Arabic RTL typography (`:lang(ar)` zero letter-spacing, no uppercase, comfortable `1.65` line-height, `.mo-mirror` icon flipping, LTR-isolated `.mo-money` figures).
- **Navigation Upgrade (`web/src/shell/Navbar.tsx`, `HomeGrid.tsx`, `shell.css`, `icons-shell.tsx`):**
  - **Visible Back button (`← Retour` desktop / `44×44px` `←` arrow phone, flips to `→` in RTL)** on every non-home screen, deterministically navigating to the parent screen (Record → List with preserved filters → Home Grid `/`) so deep links never trap users.
  - **Always-reachable Home (App Grid) button (`⊞ Accueil` desktop / `44×44px` `⊞` button phone)** in the deep-indigo top bar.
  - **Home App Grid:** Warm greeting (`Bonjour, {name}`), prominent quick-search bar (`Ctrl K`), and crisp 1 px-bordered white app tiles with soft hue-tinted icon wells.
- **Components & Low-Literacy Usability:**
  - **Status badges (`list.css`):** Always-on Mosaid status shapes (`●`, `▲`, `■`, `↻`, dashed two-tone draft) inside soft high-contrast tinted pills — never colour alone.
  - **Primary buttons (`ListView.tsx`, `ViewControlPanel.tsx`, `states.css`):** Clear `+` icon next to `Nouveau`, crisp borders on secondary buttons, pressed feedback, `44px` phone tap targets.
  - **Phone tables (`ListTable.tsx`, `list.css`):** Below `40em`, tables transform into scannable bordered stacked cards with horizontal sort chips and row selection checkboxes — zero horizontal page scroll.
  - **Forms (`form.css`):** Pill-segmented indigo statusbar, bordered white sheet on `--mo-ground`, clear bordered editable inputs with indigo focus rings.
  - **PIN Step-Up Dialog (`StepUpDialog.tsx`, `auth.css`):** Circular indigo Lock badge header, large `52px` PIN input, full-width `48px` primary confirm button with checkmark icon, blurred backdrop.
  - **Settings & Empty States (`settings.css`, `states.css`, `dialog.css`):** Subtle `--mo-paper` section bands in Settings, bordered empty-state cards, `18px` radius dialogs.

---

## 2. Verification & Test Numbers

| Check | Result | Notes |
|---|---|---|
| `npm run lint` (`oxlint` + `stylelint`) | **PASS (0 warnings, 0 errors)** | Checked 635 JS/TS files + all CSS files (logical properties & token-only rules enforced) |
| `npm run typecheck` (`tsc --noEmit`) | **PASS (0 errors)** | |
| `npm run build` + bundle budget | **PASS — 198.4 kB gzip** | Under the **250.0 kB** first-load budget (+1.1 kB vs 197.3 kB baseline); `no-admin-in-app` clean across 193 files |
| `npm test` (full Vitest suite) | **1908 / 1924 passed** (114 / 120 files); **78 / 78** core tests (`styles`, `shell`, `auth`, `no-token-storage`) passed | Remaining 14 pre-existing failures are VM timezone (`UTC` vs `Africa/Casablanca` in `demo`, `rapports`, `pointage/logic`, `chatter`) and jsdom `voice/names` blob mocks, untouched by this branch |
| Playwright E2E — `smoke`, `shell`, `list`, `form`, `auth` (desktop + phone) | **PASS — 52 / 52 (47 passed, 5 platform-skipped)** | Visual baselines updated after inspecting screenshots |
| Playwright E2E — `ventes-factures`, `inventaire`, `marches`, `parametres` (desktop) | **48 / 50 passed** | `ventes-factures`, `inventaire`, `marches` 100% pass; 2 pre-existing `parametres` strict-mode/async assertions |

---

## 3. Before / After Screenshots (`test-reports/app-design/`)

Captured across **8 screens × 2 viewports (desktop 1280×631 @1.5×, phone 390×844 @2×) × 2 directions (FR LTR, AR RTL) = 64 PNGs** (32 before, 32 after):

| # | Screen | Before (`test-reports/app-design/before/`) | After (`test-reports/app-design/after/`) |
|---|---|---|---|
| 1 | Home App Grid (`/`) | `01-home-{desktop,phone}-{fr,ar}.png` | `01-home-{desktop,phone}-{fr,ar}.png` |
| 2 | List — Ventes › Devis (`/a/ventes/devis`) | `02-list-{desktop,phone}-{fr,ar}.png` | `02-list-{desktop,phone}-{fr,ar}.png` |
| 3 | Quote Form (`/a/ventes/devis/:id`) | `03-quote-{desktop,phone}-{fr,ar}.png` | `03-quote-{desktop,phone}-{fr,ar}.png` |
| 4 | Invoice Form (`/a/ventes/factures/:id`) | `04-invoice-{desktop,phone}-{fr,ar}.png` | `04-invoice-{desktop,phone}-{fr,ar}.png` |
| 5 | Stock (`/a/inventaire/stock`) | `05-stock-{desktop,phone}-{fr,ar}.png` | `05-stock-{desktop,phone}-{fr,ar}.png` |
| 6 | Tenders (`/a/marches/appels-offres?view=list`) | `06-tenders-{desktop,phone}-{fr,ar}.png` | `06-tenders-{desktop,phone}-{fr,ar}.png` |
| 7 | Settings (`/a/parametres/general`) | `07-settings-{desktop,phone}-{fr,ar}.png` | `07-settings-{desktop,phone}-{fr,ar}.png` |
| 8 | PIN Step-Up Dialog (`StepUpDialog`) | `08-pin-dialog-{desktop,phone}-{fr,ar}.png` | `08-pin-dialog-{desktop,phone}-{fr,ar}.png` |

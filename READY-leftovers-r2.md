# READY: Round 2 Leftovers (`gemini/leftovers-r2`)

Branch: `gemini/leftovers-r2` (cut from `origin/main` at `a6d20d7`)

## Summary of Changes

### 1. Open S3 Fixes from Round 2
- **R2-T22-001** (`landing/tools/version-assets.mjs` + stamped `landing/*.html`):
  - Normalized `\r\n` to `\n` before SHA-256 hashing so Linux and Windows produce identical `?v=` asset stamps.
  - Re-stamped all 7 landing HTML pages (`index.html`, `ar.html`, `tarifs.html`, `ar-tarifs.html`, `demo.html`, `demande-recue.html`, `legal.html`).
- **R2-T22-002** (`landing/tools/check.mjs`, `landing/tools/contrast.mjs`, `landing/styles.css`):
  - Replaced hardcoded Windows `createRequire('C:/dev/moussaid/web/package.json')` with portable `createRequire(new URL('../../web/package.json', import.meta.url))`.
  - Added Linux-friendly Playwright Chromium fallback when Chrome channel is unavailable, plus a built-in ephemeral static HTTP server when invoked without CLI arguments (preserving `<url> ...` CLI compatibility).
  - Extended zero-arg runs of `check.mjs` and `contrast.mjs` to check `index.html` (FR), `ar.html` (AR), `tarifs.html` (FR), and `ar-tarifs.html` (AR).
  - Added `min-height: 24px` to `.link-arrow` in `landing/styles.css` (and re-stamped HTML) so the `Parler à l’équipe` links on `tarifs.html` pass the WCAG 2.5.8 24px phone tap-target check.
- **R2-T22-003** (`landing/tarifs.html`):
  - Added `<a href="ar-tarifs.html" lang="ar" hreflang="ar" dir="rtl">النسخة العربية</a>` inside `#mpanel` to match `landing/ar-tarifs.html`.
- **R2-EINV-002** (`api/src/einvoice/ubl.ts`, `api/test/einvoice.ubl.test.ts`):
  - Added strict calendar date validation (`isValidIsoDate`) rejecting impossible dates such as `2026-02-30`, `2026-02-29` (non-leap year), `2026-13-01`, `2026-04-31`, while accepting leap day `2024-02-29`.
  - Rejected malformed `correctedInvoiceDate` (non-null/non-empty) with `einvoice_invalid_input` instead of silently dropping it.
  - Validated `currency` against `^[A-Z]{3}$` (throwing `einvoice_invalid_input` on invalid codes while keeping `undefined` default to `MAD`).
  - Rejected empty `sellerLegal` (missing both `legal_name` and `name`) with `einvoice_invalid_input` without breaking non-business buyer tests.
  - Added 4 unit tests in `api/test/einvoice.ubl.test.ts` covering all of the above.

### 2. Rep Scope & Price List Isolation Tests (`db/test/rep-scope-once.test.ts`)
- Added `db/test/rep-scope-once.test.ts` testing all 4 required scenarios against `0166_sales_reps.sql` and `0169_wholesale_fixes.sql` (tests only, no migration changes):
  1. Reassigning a customer from rep A to rep B transfers full visibility (customers, quotes, orders, prices, price list) and revokes rep A access.
  2. Deactivating a rep (`app.set_member_active(..., false)`) causes all RLS reads to return empty and all rep RPCs to reject with `not_member`.
  3. A rep with null (unset) or explicit `own` scope sees only their own assigned customers, quotes, and orders.
  4. The default price list branch of `app._rep_price_list_ok` exposes the company's default price list + the rep's own customers' price lists only, never another rep's or an unassigned non-default price list (including a rep with zero customers and dynamic default switching).

## Verification

- `node landing/tools/version-assets.mjs --check`: **PASS** (`all asset links up to date`, exit 0)
- `node landing/tools/check.mjs`: **PASS** (`index.html` 26/26, `ar.html` 26/26, `tarifs.html` 25/25, `ar-tarifs.html` 25/25)
- `node landing/tools/contrast.mjs`: **PASS** (0 failures across all 4 pages: 351 / 354 / 603 / 735 elements checked)
- `npx --prefix api vitest run api/test/einvoice.ubl.test.ts`: **PASS** (32/32 tests)
- `npx --prefix api tsc -p api/tsconfig.json --noEmit`: 0 errors in `api/src/einvoice/` and `api/test/einvoice.ubl.test.ts` (note: pre-existing worktree symlink artifact in `api/src/executor.ts:279` because symlinked `api/node_modules/@erp/contract` resolves to the base repo checkout's older `contract/src/errors.ts`).
- `npx --prefix db tsc -p db/tsconfig.json --noEmit`: **PASS** (0 errors)
- `npx --prefix db vitest run --hookTimeout=60000 db/test/rep-scope-once.test.ts db/test/sales-reps.test.ts`: **PASS** (23/23 tests: 19 in `sales-reps.test.ts` + 4 in `rep-scope-once.test.ts`)
- `npm --prefix web run lint`: **PASS** (0 warnings, 0 errors across 633 files)

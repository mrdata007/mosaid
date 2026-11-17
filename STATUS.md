# STATUS

- 2026-11-17: **Plan 1 (gate tests) built** — `tools/gate-tests`: photo scorer, Claude photo reader, runner with cost guard + report (PASS / FAIL / INCOMPLETE), Darija voice kit (Excel with live formulas). 62 tests. Darija phrases checked by Ali. **Merged to main.**
- 2026-11-17: **Plan 2 (data core) built** — migrations 0001–0011: tenancy + isolation, gap-free numbering, catalog, stock ledger with CMUP, production memory, cost estimate, projects, audit trail. Sonnet QA + Fable review done, fixes done. **Merged to main.**
- 2026-11-17: **Plan 2b (roles + VAT) built** on `feature/roles-and-vat` — migrations 0012–0017: permission catalogue (22 codes), 8 template roles the CEO can copy/edit, owner-only role management, lockout + shop-phone guards, wage writes behind `wages.edit`, amounts TTC with VAT part, company cost basis ttc|ht. **238 tests pass, 1 skipped**, typecheck clean. Sonnet QA: pass with fixes; Fable: signed off with conditions; fixes + docs done (f925e8d). **Merged to main.**
- 2026-11-17: **Real Postgres 16.16 run passed** (Docker): 243/243 tests, incl. the 20-caller numbering race and the cost-basis vs first-receipt race. Branch `feature/pg16-check` (not merged yet).

## Waiting for Ali

- Defaults to confirm: admin role without stock value/profit; only owners manage roles; margin = sale − sale VAT − cost.
- Pilot company: does it charge VAT and recover VAT on purchases? If yes, accountant should confirm cost basis "HT" before the first stock entry.
- ~50 workshop photos (in progress) → OK for the paid photo run (≈ $0.90).
- Photo pass mark: ≥ 90% items found, ≥ 80% quantities exact — confirm.
- Voice test: pick a TTS engine; record a human set; session with 5 owners.
- Hosting decision + lawyer (CNDP) — lawyer approved.
- 2026-11-17: **Plan 3 (commercial) built** on `feature/plan-3` — migrations 0018–0035: stock corrections, run close, FEFO, project lifecycle, partners + Checker, purchasing, supplier invoices, quotes/orders/delivery notes, invoices + credit notes (gap-free, no backdating, immutable, `FA-YYYY-NNNN`), cash, payments + LCN/cheques, aging, expenses, VAT summaries, invoicing_live safety switch. Reviewed by Sonnet (4 blocks) + Fable; all fixes in. PGlite 528 passed / 12 skipped; **Postgres 16: 540/540**. **Merged to main (a42e733).**
- 2026-11-17: Project moved to `C:\dev\moussaid` (out of OneDrive). Photo test done ($0.53): Sonnet best (88% items / 76% exact), see DECISIONS.
- 2026-11-17: Department roles, HT prices, invoice format lock, stable VAT months (0036), admin without costs by default (0037). **main** verified after merge: PGlite 565 passed / 12 skipped; **Postgres 16: 577/577**; gate tools 62/62; tsc clean.
- 2026-11-17: **Plan 4 Block A merged to main (32af510)** — migrations 0038–0041: device-bound PIN login, sessions + step-up, shop phones (shop ops only), delegated admin `users.manage` (never touches owners or stronger people), QR-only phone enrolment, photo/file upload with per-company and per-person daily caps, `devices.manage` removed. Security review: Sonnet + Fable + Sonnet re-check, all fixes in. **main** after merge: db PGlite 628 passed / 12 skipped; api 80 passed / 4 skipped; tsc clean (db, contract, api). Builder's PG16 run: db 640/640, api 84/84 (first run on a fresh server flakes: parallel role creation — test setup only).
- Next: Odoo import (branch `feature/odoo-import`, renumber its 0038 migration to 0042 before merge; trial run done, test load waiting for Ali) · Plan 4 Blocks B–D (phone screens) · fix the PG16 first-run test flake.
- 2026-11-17: **Odoo importer merged to main (d7e08b5, migration 0042).** Practice load of Ali's real Odoo export (local Docker PG16 `erp-odoo-practice`, database `practice2`): 167 customers, 330 suppliers, 13 056 products, **189 unpaid invoices = 23 665 435,54 MAD** (matches the file to the centime); a second run creates nothing. main: db 644 passed / 12 skipped; api 80 passed / 4 skipped; importer 84/84 (on the branch); tsc clean. Waiting in the ERP after a real load: ~500 Checker checks (names / ICE) and 4 ICE values not 15 digits.

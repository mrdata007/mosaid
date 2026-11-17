# STATUS

- 2026-11-17: **Plan 1 (gate tests) built** — `tools/gate-tests`: photo scorer, Claude photo reader, runner with cost guard + report (PASS / FAIL / INCOMPLETE), Darija voice kit (Excel with live formulas). 62 tests. Darija phrases checked by Ali. **Merged to main.**
- 2026-11-17: **Plan 2 (data core) built** — migrations 0001–0011: tenancy + isolation, gap-free numbering, catalog, stock ledger with CMUP, production memory, cost estimate, projects, audit trail. Sonnet QA + Fable review done, fixes done. **Merged to main.**
- 2026-11-17: **Plan 2b (roles + VAT) built** on `feature/roles-and-vat` — migrations 0012–0017: permission catalogue (22 codes), 8 template roles the CEO can copy/edit, owner-only role management, lockout + shop-phone guards, wage writes behind `wages.edit`, amounts TTC with VAT part, company cost basis ttc|ht. **238 tests pass, 1 skipped**, typecheck clean. Sonnet QA: pass with fixes; Fable: signed off with conditions; fixes + docs done (f925e8d). **Not merged yet.**
- Everything tested on PGlite (Postgres 18.6) only — **not yet on real Postgres 16**. What that run must cover is in `db/README.md`.

## Waiting for Ali
- **Merge `feature/roles-and-vat` → main.**
- **Postgres 16 run** (before any real data / before Plan 3 migrations): Docker Desktop is not installed (only WSL/Ubuntu). Either re-run `winget install -e --id Docker.DockerDesktop` as admin, or install Postgres in Ubuntu.
- Defaults to confirm: admin role without stock value/profit; only owners manage roles; margin = sale − sale VAT − cost.
- Pilot company: does it charge VAT and recover VAT on purchases? If yes, accountant should confirm cost basis "HT" before the first stock entry.
- ~50 workshop photos (in progress) → OK for the paid photo run (≈ $0.90).
- Photo pass mark: ≥ 90% items found, ≥ 80% quantities exact — confirm.
- Voice test: pick a TTS engine; record a human set; session with 5 owners.
- Hosting decision + lawyer (CNDP) — lawyer approved.

# STATUS

- 2026-11-17: repo created; branch `feature/gate-tests`.
- 2026-11-17: **Plan 1 (gate tests) built** — `tools/gate-tests`: photo scorer, Claude photo reader, runner with cost guard + report (PASS / FAIL / INCOMPLETE), Darija voice kit (Excel with live formulas). 62 tests pass, typecheck clean. Sonnet QA: pass with fixes → fixes done (3740429).
- 2026-11-17: **Plan 2 (data core) built** on `feature/data-core` (branched from `feature/gate-tests`), migrations 0001–0011: roles + session context, tenancy + cross-company isolation, gap-free numbering, catalog, stock ledger with CMUP, production memory (draft taps/photos), deterministic cost estimate, projects with frozen budget + actuals, audit trail, review fixes. **155 tests pass, 1 skipped** (concurrency test needs real Postgres 16), typecheck clean.
  - Sonnet QA: pass with fixes. Fable final review: signed off with conditions. Fixes done (07078c0).
  - Tested on PGlite (embeds Postgres 18.6) only — **not yet on real Postgres 16**.
  - Plan 3 to-do list from the reviews is in `db/README.md`.

## Waiting for Ali
- ~50 real workshop photos + filled `items.csv` / `truth.csv` → then OK for the paid photo run (estimate ≈ $0.90 for 50 photos on Opus 5.5).
- Photo pass mark: ≥ 90% items found, ≥ 80% quantities exact — confirm.
- Native Darija speaker to check the 15 phrases; pick a TTS engine; record a human set; session with 5 owners.
- **Docker** (Fable's condition before Plan 3): Ali runs `wsl --install` (admin, restart) then `winget install -e --id Docker.DockerDesktop`. Then: full suite + concurrency test on `postgres:16`.
- May the office **read** wage rates (it can enter them)? Currently yes.
- May the office see prices on purchase documents it types in? (Fable recommends yes; CMUP, stock value, margins stay owner-only.)
- Accountant to confirm: costs stored excluding recoverable TVA (HT); what applies to companies that can't recover TVA.
- Hosting decision (managed Supabase vs Moroccan host) + lawyer (CNDP).
- Merge `feature/gate-tests` and `feature/data-core` → `main` (needs Ali's OK).

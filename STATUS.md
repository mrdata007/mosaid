# STATUS

- 2026-11-17: repo created; branch `feature/gate-tests`.
- 2026-11-17: **Plan 1 (gate tests) built** — `tools/gate-tests`: photo scorer, Claude photo reader, runner with cost guard + report (PASS / FAIL / INCOMPLETE), Darija voice kit (Excel with live formulas). 62 tests pass, typecheck clean. Sonnet QA: pass with fixes → fixes done (3740429).
- 2026-11-17: **Plan 2 (data core) written** by Fable — `docs/superpowers/plans/2026-11-16-plan-2-data-core.md` (9 tasks). Not built yet.
- 2026-11-17: **Plan 2 Task 1 built** on `feature/data-core` (ce1c4cc): `db/` package, migration runner, PGlite test harness, roles + session context (0001). PGlite go/no-go = **GO** (8/8). Note: PGlite embeds Postgres **18.6**, not 16, so PG16-only discipline must be kept by hand and checked once on Docker `postgres:16`. 15 tests pass, typecheck clean.

## Waiting for Ali
- ~50 real workshop photos + filled `items.csv` / `truth.csv` → then OK for the paid photo run (estimate ≈ $0.90 for 50 photos on Opus 5.5).
- Photo pass mark: ≥ 90% items found, ≥ 80% quantities exact — confirm.
- Native Darija speaker to check the 15 phrases; pick a TTS engine; record a human set; session with 5 owners.
- Docker: Ali runs `wsl --install` (admin, restart) then `winget install -e --id Docker.DockerDesktop`. Needed only for the final numbering concurrency test.
- Merge `feature/gate-tests` → `main` (needs Ali's OK).

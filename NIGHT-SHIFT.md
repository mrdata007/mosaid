# NIGHT SHIFT — 2026-11-20 → 21

```
JOB:         Build the ledger + CGNC plan (docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md,
             revision 4 with the accountant's answers), task by task, block by block, as far as the night goes.
REPO/BRANCH: C:\dev\moussaid — new worktree C:\dev\moussaid-ledger-build, branch
             night-shift/2026-11-20-ledger, cut from feature/ledger-plan (= main + the plan). Never main.
DONE WHEN:   each task: the tests the plan names for it pass (db / api / contract on PGlite) + root
             typecheck clean; each block: Postgres 16 run green in a throw-away local Docker container,
             and its REVIEW STOP done (Sonnet security read + Fable verdict, fixes in).
STEPS:       0. Wait for Fable's revision 4; commit it on feature/ledger-plan; cut the build branch.
             1. Block A: Tasks 1–3 (core tables, CGNC chart, posting rules) → REVIEW STOP.
             2. Block B: Tasks 4–5 (sales, supplier bills, expenses post) → REVIEW STOP.
             3. Block C: Tasks 6–7 (payments, cheques/LCN, cash, stock, production) → REVIEW STOP.
             4. Then D, E, F… in plan order, same rule, until morning or a STOP.
             Each task: its own check, one commit, one STATUS.md line (result + test output summary).
ALLOWED:     edit db/, api/, contract/, docs/, STATUS.md, NIGHT-SHIFT*.md in the build worktree
             (web/ only when the plan's web block is reached); run tests, typecheck, build;
             start/stop/remove throw-away local Docker Postgres 16 containers; commit to the branch.
NOT ALLOWED: merge into main, push anything, force-push, deploy, publish, delete (moving to
             _to_delete/ counts), install new packages, spend money/credits outside the agents,
             touch secrets or production data, edit or commit outside ALLOWED paths, run anything
             against a live/production database or service, use real pilot data (plan Task 9 dry run
             waits for Ali).
STOP IF:     a step fails 3 times; a Fable verdict says FIX FIRST twice on the same block; a decision
             needs the accountant or Ali (noted, the rest goes on where it does not depend on it);
             the plan turns out wrong.
MODEL:       builders = Sonnet 5.5 (Ali's call); security reads = Sonnet; verdict at each REVIEW STOP =
             Fable 5.2 (as the plan says); Opus only for a step Sonnet failed twice. Builder and checker
             are always different agents.
HOW IT RUNS: in this Claude session on Ali's PC (PC stays on); long test runs in the background.
REPORT:      NIGHT-SHIFT-REPORT.md in the build worktree + push notification if available.
```

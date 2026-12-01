# Rules for Claude builders on Mosaid (lead: Claude main session), 2026-11-29

Mosaid = Moroccan SME ERP, repo github.com/mrdata007/mosaid (Fastify + PostgreSQL; contract/, db/, api/, web/;
French + Arabic RTL, phone first 375 px). Issues come from a bug-hunting swarm: read yours with `gh issue view N`.

SETUP
- git -C C:\dev\moussaid fetch origin; git -C C:\dev\moussaid worktree add C:\dev\moussaid-wt\cl-<issue> -b claude/<issue>-<short> origin/main
- Work ONLY in your worktree. Never edit, commit or switch branches in C:\dev\moussaid; never touch C:\dev\erp-data,
  servers, secrets or real company data (never company 49ab0e08).
- You may run `npm ci` in your worktree's contract, knowledge, db, api, web (locked packages only; never add or
  upgrade a package).

CODE RULES
- Migrations: ONLY the number the lead gave you (Codex uses 0860-0899; Claude builders 0900-0949). Never edit a
  migration that is on origin/main.
- Any CREATE OR REPLACE of an existing SQL function: copy it from the HIGHEST-numbered migration defining it
  (git grep -n "FUNCTION <schema>.<name>(" db/migrations), check its helpers were not redefined later, change only
  !! "Highest" means APPLIED LAST: db/src/migrate.ts deliberately applies 0329 after 0563/0564 (and 0331 after
  0329). For any function defined in 0329/0331, the live body is 0329/0331's even if 0563/0564 also define it.
  the lines needed, restate OWNER/REVOKE/GRANT. Say in the PR which migration each function came from.
- Permission checks in plpgsql (a LANGUAGE sql check can be skipped by the planner).
- Registry SQL: no ";" anywhere, no "${", starts with SELECT or WITH; a write op is exactly one app.* call.
- Web: no literal text in JSX (FR + AR keys, added in place, never reordered); RTL with logical CSS; 375 px.
- PIN only on rare high-stakes actions.
- api/test/release-*.test.ts: if your fix turns an `it.fails` / `test.fail` for your issue green, change it to a
  normal test in the same PR and mark the row green in docs/launch/workflow-catalogue.md
  (api/test/release-catalogue.test.ts must pass).

TESTS
- Every fix has a test that FAILS on origin/main and PASSES on your branch: prove it (run it once against main) and
  say so in the PR. Never weaken, skip, retry or delete an existing test; if one must change, explain why.
- Run and paste REAL counts: `npm run typecheck` (root) + the vitest files of the area you touched (db/api/web/
  contract), plus web lint + build if you touched web. PG16-only tests skip without TEST_DATABASE_URL: say which.
  The lead runs the full 9-job CI on the server.
- LAPTOP LOAD (Ali 2026-11-30, the laptop is slow): run ONLY the vitest files you created or changed, with
  --maxWorkers=2. Never run a whole package suite (no `npm test`, no `vitest run` without files), no local Docker/
  PostgreSQL. PG16 and full suites run on the CI server (the lead does it). Stop any background test or watcher before
  you report.
- SCRATCH FILES (2026-12-01): never write to the shared session scratchpad. Keep PR bodies, logs and probes in
  C:\dev\moussaid-wt\<your-worktree>-scratch\ (outside git). Before `gh pr edit --body-file`, check the file is yours.

DELIVERY
- Commit on your branch, push, open a DRAFT PR: title "fix(<area>): <what> (#N)", body starts "Fixes #N", then
  root cause (2 lines), fix, files, migration + function sources, test proof, counts, doubts.
  Money/tax: first line "MONEY - Fable review". Login/permissions/personal data: "SECURITY - second review".
- End commit messages with "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" (Sonnet builders: Claude
  Sonnet 5.5) and the PR body with "🤖 Generated with [Claude Code](https://claude.com/claude-code)".
- Do not merge, deploy or edit STATUS.md. If the issue needs a product decision, stop and report the options.

REPORT (one screen): PR link + head commit, root cause, files, migration, test proof, counts, doubts.

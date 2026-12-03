# Rollback drill (gate line 10) - log template

Goal: prove the previous version runs on the NEW database, and how long it takes. Migrations are never rolled
back: the old programs run on the newer schema (the new migrations only add; check the release notes of the
deploy for any that is not additive before the drill). Do it once on the live server before Mon Atelier starts,
in a quiet hour, with the lead at the keyboard.

Command: `sudo deploy/mosaid.sh rollback <tag>`. `<tag>` is one of `prev-<UTC date>T<time>` (list with
`deploy/mosaid.sh rollback --list`). `up` (so every deploy) keeps the images it replaces as such a tag, the 5
newest. A deploy made BEFORE this PR left none: the first drill needs one deploy of this version first.
Rollback goes back to a tag, never to a git sha: a sha has no image unless it was tagged.

| Field | Value |
|---|---|
| Date / lead | |
| Version running now (commit, `git -C /opt/mosaid-src log -1` or the deploy log) | |
| Tag rolled back to (from `--list`) and what commit it was | |
| Newest migration applied (`/healthz` "migrations" field) | |

## Steps (write the clock time at each line)

| # | Step | Clock | Result |
|---|---|---|---|
| 0 | `deploy/mosaid.sh rollback --list` shows at least one tag; `deploy/mosaid.sh rollback --dry-run <tag>` prints the plan and changes nothing | | |
| 1 | Start the stopwatch. Run `deploy/mosaid.sh rollback <tag>` | | |
| 2 | Step 1/3 backup finished without error (the command stops by itself if not; then nothing was touched) | | |
| 3 | Step 2/3 api, admin-api, web up on the old tag (no migrate ran) | | |
| 4 | Step 3/3 smoke test all `ok`, line `ROLLBACK-OK tag=...` printed | | |
| 5 | Stop the stopwatch. Total time (target: under 10 minutes) | | |
| 6 | Check the running tags: `docker compose -p mosaid ps --format '{{.Service}} {{.Image}}'` shows api, admin-api, web on `<tag>` | | |
| 7 | By hand on the old version: sign in on a TEST company, open one invoice, create and delete one draft | | |
| 8 | `curl -s https://<api name>/healthz` still shows the new migration number (schema untouched) | | |
| 9 | Go forward again: `deploy/mosaid.sh restart` (rebuilt `local` images, runs migrate: nothing to apply). Smoke test: `deploy/mosaid.sh smoke` all `ok`; time | | |

Notes on what the smoke test can say during a rollback: it compares the page's security headers with
`web/vite.config.ts` of the checked-out code. If the old web image had other headers, that one line fails: write it
down as expected, not as a failed drill, but only when the difference is that line alone.

## If it goes wrong

- Backup failed in step 2: nothing changed; fix the backup first (`deploy/mosaid.sh check-backup`).
- Old images do not start or smoke fails (`ROLLBACK-SMOKE-FAILED`): run `deploy/mosaid.sh restart` to be on the newest again, and note the log lines.
- Never run SQL to undo a migration. A migration that is not additive means rollback is not possible for that release: write it in the release notes.

## Verdict

| Passed (all steps, time under target, old version signed in on the new database) | yes / no |
|---|---|
| Time to roll back (step 5) / time to go forward (step 9) | |
| Signed (lead) | |

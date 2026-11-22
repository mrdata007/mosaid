# How we work on Mosaid (Claude, Codex, Gemini)

All work lives on **GitHub** (`mrdata007/mosaid`). Nothing exists only on someone's computer.
**BOARD.md** on `main` is the one task list. These rules win over older handoff notes where they disagree.

## The loop for every piece of work

1. **Start from the latest `main`:** `git fetch origin && git switch -c <prefix>/<task> origin/main`.
   - Prefixes: `claude/`, `codex/`, `gemini/`.
   - One task per branch.
2. **Commit and push your branch** as you go. Never push to `main`. Never force-push and never delete a branch.
3. **Open a pull request into `main`** when the work is ready.
   - Title: what it does, in plain words.
   - Description: the READY block (format below).
4. **CI runs by itself** on the pull request:
   - typecheck and unit tests for every package (PGlite);
   - db and api on PostgreSQL 16;
   - web lint and build;
   - the screen tests on Windows.

   A red check means: fix it on your branch and push again.
5. **The lead reviews**, independently, every change touching money, logins, access or personal data, and merges when CI is green.
   - Only the lead (or Ali) merges into `main`.
   - Codex, Gemini and other Claude sessions never merge.
6. **Deploy** = GitHub → Actions → **Deploy** → Run workflow (`main`). Only Ali (mrdata007) can start it; any other account is refused. It runs:
   1. backup;
   2. switch to the new version;
   3. 19 live checks;
   4. backup again.

   Nobody deploys any other way.

## Rules that never change

- **Secrets** live only in GitHub encrypted Secrets and on the server. Never in a file, a commit, a log or a message.
- **Company data** (customers, voice recordings, real documents) never goes to GitHub. Tests use invented data only.
- **The live server** is touched only by the Deploy workflow. No test ever runs against it.
- **Migrations:** each task gets its number range on BOARD.md.
  - Never edit an existing migration.
  - `api/test/health.test.ts`, `STATUS.md` and `DECISIONS.md` are the lead's.
- **Money:** integer centimes, debits equal credits, a declared period never changes.
- **PIN:** asked only for rare high-stakes actions; one PIN lasts 60 minutes.
- **Screenshot baselines are made on GitHub:** Actions → Screenshots → Run → review the PR. The workflow redraws only the changed pictures on windows-latest (the same machine that checks them), pushes a `bot/screenshots-<run id>` branch and opens a pull request into main; it never pushes main. Don't commit baselines from your own computer. The browser is pinned in `web/playwright.config.ts` (Casablanca time, fr-FR, light, fixed viewports). A pull request opened by the workflow does not start CI by itself (GitHub rule): close and reopen it, or push an empty commit, to run the checks.
- **Unclear money, tax or legal point:** write it in the pull request as BLOCKED, with options. Never guess.

## READY block (pull request description)

```
READY <task>
Branch: <name>   Based on main: <sha>
Migrations: <list or none>
What: <short list>
Tests: <what you ran, numbers>; CI: <link once green>
Review notes: <self-review or reviewer verdict>
Open: <anything blocked, with options>
```

# Mosaid: break-and-fix loop (brief for Gemini Carbon + Neon)

**Who reads this:** a lead Gemini agent (Carbon) that runs a swarm of Gemini agents (Neon testers, Carbon fixers).
**Goal:** break Mosaid on fake companies, fix what breaks, repeat until a full round finds no S1 or S2.
**Base brief:** `docs/testing/2026-11-19-full-erp-break-test.md`. It holds the safety rules (§0), how to start the app (§1), the agent areas (§2), how to test (§3), severities (§4), the finding format (§5) and the reports (§6). **Read it fully first.** This file adds the fix loop and what changed since 2026-11-19. Where they differ, this file wins.

Mosaid is an AI ERP for Moroccan small businesses (construction and aménagement, manufacturing, wholesale). French first, Arabic right-to-left supported. The web app follows Odoo's look.

---

## 0. Rules that win over everything

1. **Safety rules §0 of the base brief all stand.** Local only, fake data only, no secrets in reports, no outside providers.
2. **Never touch the live server** (<live server>, mosaid.ma, app/api/mcp/admin.mosaid.ma), Brevo, Meta/WhatsApp, Google AI Studio, Anthropic, Hetzner, or the public tender portal (marchespublics.gov.ma).
3. **No paid AI calls from the app under test.** Keep `INBOX_READER` unset or `fake`. No `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `MISTRAL_API_KEY` or `RECOVERY_*` in the test stack. (Your own Gemini usage as the tester is Ali's account; keep it reasonable.)
4. **Git:** never push, never merge into `main`, never force anything, never rewrite history, never delete a branch. Each fix is its own branch `gemini/fix-<finding-id>` made from the current local `main`. The Claude lead merges.
5. **Never delete files.** Move them to `C:\dev\moussaid\_to_delete\`.
6. **Do not touch:** `DECISIONS.md`, `.agents/`, `docs/reviews/`, `C:\dev\erp-data\`, any `.env` / `mosaid.env` holding real values, voice files.
7. **Stop and write a `BLOCKED` note** (see §4) instead of guessing when a fix needs a product decision on money, VAT, security or personal data.

---

## 1. Changes since the 2026-11-19 brief

Use these updates when testing the areas in §2 of the base brief.

- **T07 Marchés notices (0212, 0213, 0218):** notices now carry details and **lots** (estimate and caution per lot, sums). **"Suivre"** copies the lots into the tender. The notice caution is kept on the tender unless the lots really carry it, so it is never counted twice and never lost. There is a one-time **refresh pass** for older notices (fills empty fields only, never overwrites) and a **lot retry** (a failed lot page is tried once more, then given up). Test the importer only with saved fake HTML through the test code, **never against the real portal**.
- **T13 Boîte de réception (0200, 0219):** the inbox reader has `INBOX_READER=off|fake|claude|gemini`. In the test stack keep it **off or fake**. Check the reasons shown when a document is not read (budget, too many pages, refused) and that **nothing calls an outside host**.
- **T14 Paramètres / owner recovery (0157, 0221 when merged):** **e-mail only**. The server runs with no SMS provider. The recovery page asks for an e-mail, refuses a phone number with a French message, and gives the same answer for any e-mail (no account enumeration). In Paramètres the SMS choice is disabled; a verified e-mail is the default channel. With no e-mail provider at all: `recovery_unavailable`.
- **T21 Wholesale (0186): the credit hold is now built.** A customer on hold cannot get a counter sale or a new confirmed order (refused). Sales reps see the hold read-only. The gear label switches to "Débloquer". Test who may put on and lift a hold (PIN), and that cheques, LCN and returns still reconcile.
- **T23 Excel / CSV imports are on main** (0195, 0196, 0197–0199, 0222). Test the full T23 brief. Fixed since the last QA: header row found within the first 10 rows (plus a "Ligne des titres" choice), hidden or empty sheets skipped (plus a "Feuille" choice), footer totals (**"TOTAL QUARTZ 5W30" is a product, not a total**), "Montant TTC" never auto-mapped to "Reste à payer", RC with city split, phones normalised, unmapped cells wiped at the first test, re-picking a sheet or header row **does not use one of the 20 uploads a day**. The opening stock dry run on 800 lines takes about 3 s; over 30 s is a finding.
- **T24 Identifiants (0193, 0194, 0210):** add the "Débloquer le mot de passe" button (admin, PIN) and the VAT rates seeded for a new company (0217 when merged: a brand-new company must have 20 / 14 / 10 / 7 / 0 % ready).
- **T19 Contrats & Dossier (0185, 0188, 0214–0216 when merged):** margin on **work done** with price revision; billed-only fallback with its label. "Créer le marché" from a notice-born tender must work without errors. "Vérification" must list contract terms and approved décomptes.
- **NEW T25 Admin dashboard (back office, 0205–0209):** a separate site, `https://admin.mosaid.localhost:18443`, for Mosaid staff only, with its own login: **e-mail + password only**, lock-out at most 1 h. Staff accounts come from `deploy/mosaid.sh staff create --email ... --name ... --role admin` (localtest does it). Test:
  - the company list, creating a company and its access sheet, demo requests, the health page (yes/no flags only, **never a value**), heartbeats, audit;
  - the **IP allow-list** (`ADMIN_ALLOW_IPS`): set one address, check others get 403;
  - lock-out timing and that a staff password never opens a customer company's data beyond what the dashboard shows;
  - **no customer cookie works on the admin site and no staff cookie works on the app**;
  - `npm --prefix web run e2e:admin` must pass.
- **T22 Landing:** rebuilt to the Rillet-style layout (Archivo font, sticky hero, footer). `landing/tools/check.mjs` must stay 25/25 in FR and AR, and `contrast.mjs` must report 0 failures.

**Agents this round:** T01–T25 and X1–X6 (31 agents).

---

## 2. The loop

```
Round N:
  1. TEST   Neon agents (T01–T25, X1–X6) test current local main -> findings (base brief §5)
  2. TRIAGE Carbon lead dedupes, ranks, writes test-reports/round-N/TRIAGE.md
  3. FIX    Carbon fixers fix every S1, then every S2, then the S3 they can do cheaply
  4. HAND   each fix -> READY note -> the Claude lead merges into main and runs the full suite
  5. RETEST the finding's agent re-runs its exact steps on the new main -> FIXED / STILL BROKEN
Next round on the merged main. Stop when a full round has 0 S1 and 0 S2 open (GAPs are listed, not fixed).
```

- **Round 1** is the full test of all 31 areas. Later rounds retest the fixes, then re-run the areas touched by the fixes, X1 (security) and X2 (money and stock) every time.
- **Cap:** at most 5 rounds. Then stop and report what is still open.
- **Waiting for merges:** after step 4, test only areas whose fixes are already merged. Don't retest against an unmerged branch.

---

## 3. How a fixer works (Carbon)

1. **One finding = one branch** `gemini/fix-<id>` (e.g. `gemini/fix-T03-012`), from current local `main`, in its own git worktree under `C:\dev\moussaid\.claude\worktrees\gemini-fix-<id>`. **Never two fixers on the same files at once.** Check `test-reports/fixes/LEDGER.md` first and claim your files there.
2. **Test first:** write a test that fails because of the bug, then fix the code, then see it pass.
3. **Find the root cause.** Don't hide a symptom in the screen if the server is wrong. Money, stock, rights and VAT must be enforced in SQL/API, not only in the web.
4. **Database changes:** a new migration file, never an edit to an existing one. **Your migration numbers are 0400–0449** (0230–0251 were used by round 1), take the next free one from `LEDGER.md` and write it there before you start. Migrations may run in any order; bump `api/test/health.test.ts` to your number only if it is now the highest.
5. **Follow the repo rules:** read `CLAUDE.md` (root) first: op registry, `*_once` with `clientEventId` for replays, step-up PIN on money ops, the construction-pack rule, French text in `web/src/i18n/fr/*.json` (Arabic in `ar/`), no new libraries without a GAP note.
6. **Run tests:** the repo has **no root workspace**; each package installs and tests on its own:
   ```bash
   cd contract && npm ci && npx tsc --noEmit -p . && npm test
   cd db       && npm ci && npx tsc --noEmit -p . && npm test
   cd api      && npm ci && npx tsc --noEmit -p . && npm test
   cd web      && npm ci && npx tsc --noEmit -p . && npm test && npm run lint && npm run build
   ```
   While working, run only the files you touched (`npx vitest run test/<file>`). Before READY, run the full suites of every package you touched, **one package at a time** (the machine overloads, and a test that times out under load must be re-run alone before you call it a failure).
7. **Commit** on your branch with explicit paths (`git add <file> ...`, never `git add -A`), message `fix(<area>): <what> (<finding-id>)`.

---

## 4. Hand-off notes

Write one file per fix, `test-reports/fixes/READY-<id>.md`:

```
READY <id> [S1|S2|S3] <one-line title>
Branch: gemini/fix-<id>   Commit: <sha>   Based on main: <sha>
Migration: 02xx_<name> (or none)
Root cause: <one or two lines>
Fix: <what changed, files>
Tests: new <file:test name>; full suites: contract x/x, db x/x, api x/x, web x/x, lint clean, build ok
Risk: <what else it could touch>
```

- **BLOCKED** instead of READY (`test-reports/fixes/BLOCKED-<id>.md`) when you need a product call, with 2–3 options and your recommendation. The Claude lead decides for Ali.
- Keep `test-reports/fixes/LEDGER.md` current: one line per finding: id, severity, owner agent, branch, migration, state (claimed / READY / merged / FIXED / STILL BROKEN / BLOCKED).

---

## 5. Done when

- A full round ends with **0 open S1 and 0 open S2**, or 5 rounds are done.
- Every fixed finding is retested FIXED on merged main.
- `test-reports/SUMMARY.md` (per base brief §6) is updated each round, plus:
  - per round: found / fixed / still broken;
  - the open list with severity;
  - the ranked GAP list;
  - what could not be tested and why.
- The test stack is stopped (`docker compose -p <project> down -v`, the project name printed by localtest), unless Ali asks to keep it.
- Nothing pushed, nothing deployed, nothing outside this computer touched.

# Mosaid: Sage-parity accounting extensions (brief for Gemini and Codex)

**Who reads this:** Gemini (Task 2) and Codex (Task 1). Each works on its own task only.
**Repo:** GitHub `mrdata007/mosaid` (private). Base: branch `main`. The task briefs are on branch `feature/accounting-extensions`.
**Lead:** a Claude session on Ali's computer reviews, merges and tests everything. You never merge.

Mosaid is an AI ERP for Moroccan small businesses (accounting, stock, construction sites, public tenders). French first, Arabic supported. Money is in integer centimes, never floats.

---

## 0. Rules (they win over everything)

1. **Read first:** `CLAUDE.md` (root) for the code rules, then the spec and your task brief (§1).
2. **Your own branch only:**
   - Gemini: `gemini/sage-einvoice`
   - Codex: `codex/sage-x0`
   - Cut it from current `main`. Push **only that branch** to GitHub; Ali allows this.
   - **Never push or merge `main`.** Never force-push, never rewrite history, never delete a branch.
3. **Never edit these files** (the lead sets them at merge): `api/test/health.test.ts`, `STATUS.md`, `DECISIONS.md`, `db/README.md`.
   - Shared lists (permissions, error codes, READ_OPS, i18n files) are **append-only** inside a block marked with your task name.
4. **Migration numbers:**
   - Task 1 (Codex): **0260–0263** only.
   - Task 2 (Gemini): **no migration**.
   - Never edit an existing migration; always add a new file.
5. **Fake data only.** Never touch the live server (mosaid.ma, <live server>), Brevo, Meta, Google AI Studio, Anthropic, or the tender portal.
   - No real API keys in tests. Never print secrets.
6. **Money, VAT, ledger, permissions and personal data are enforced in SQL / the API**, never only in the web screens.
7. **Downloads:**
   - Gemini may download the official OASIS UBL 2.1 schemas (free, public; Ali said yes on 2026-11-21) into the folder the brief names.
   - Nothing else without asking the lead.
8. **Never delete files.** Move them to `_to_delete/` at the repo root.
9. **Stuck on a product, legal or tax decision?** Write a BLOCKED note (§4) with 2–3 options and your recommendation, then carry on with what you can do. Don't guess on VAT or legal mentions.

---

## 1. What to read, and your task

- **Spec (authority):** `docs/superpowers/specs/2026-11-21-ledger-extensions.md` on branch `feature/accounting-extensions`, sections 2.0–2.6, phases 3.1, migration ranges 3.2, merge order 3.3.
- **Briefs:** `docs/handoff/accounting-ext/README.md` plus one task file each, same branch.

| Task | Who | Brief | Scope | Sensitive |
|---|---|---|---|---|
| **1. Foundations X0** | **Codex** | `TASK-1-foundations-X0.md` | `legal_parameters` table and CLI; audit-log read rules and masking trigger (CIN, wages); `bank_accounts`. Migrations 0260–0263. | **Yes:** permissions and personal data. It changes who can read the audit log. |
| **2. E-invoice file** | **Gemini** | `TASK-2-einvoice-file.md` | A pure TypeScript UBL generator plus schema tests, only under `api/src/einvoice/`. No DB, not wired to anything. | No |

The two tasks share no files, so you can work at the same time. Task 3 (bank import) and the later phases are **not yours yet**.

---

## 2. How to work

1. Write a test that fails first, then the code, then see it pass.
2. **Tests:** the repo has **no root workspace**; each package installs and tests on its own:
   ```bash
   cd contract && npm ci && npx tsc --noEmit -p . && npx vitest run
   cd db       && npm ci && npx tsc --noEmit -p . && npx vitest run
   cd api      && npm ci && npx tsc --noEmit -p . && npx vitest run
   cd web      && npm ci && npx tsc --noEmit -p . && npx vitest run && npm run lint
   ```
   - While working, run only the files you touched.
   - Before READY, run the full suites of every package you touched, one package at a time.
   - A test that times out under load must be re-run alone before you call it a failure.
3. Commit with explicit paths (`git add <file>`, never `git add -A`). Message: `feat(<area>): <what> (sage-task-N)`.
4. Before READY, merge the latest `main` into your branch and run the tests again.

---

## 3. Done when

**Task 1 (Codex):**
- every item of `TASK-1-foundations-X0.md` is built;
- migrations 0260–0263 only;
- role tests show who can and cannot read the audit log, with CIN and wages masked for everyone but the allowed roles, at db and api level;
- the full db, api and contract suites are green.

**Task 2 (Gemini):**
- every item of `TASK-2-einvoice-file.md` is built under `api/src/einvoice/`;
- the generated files validate against the downloaded UBL 2.1 schemas, with tests;
- amounts are checked to the centime, and the VAT breakdown per rate matches the invoice;
- the api suite is green.

---

## 4. Hand-off

Push your branch, then write the note in the PR description, or as `docs/handoff/accounting-ext/READY-<task>.md` on your branch:

```
READY sage-task-<N> <title>
Branch: <name>   Commit: <sha>   Based on main: <sha>
Migrations: <list or none>
What: <short list, files>
Tests: new <files>; full suites: contract x/x, db x/x, api x/x, web x/x, lint clean
Risk: <what else it could touch>
Open: <BLOCKED items, with options>
```

**What happens next:**
1. The lead reviews it with a different AI. Permissions and money always get a second review.
2. The lead merges it into `main`, runs the full suites and tells Ali.
3. Fixes come back to you on the same branch.

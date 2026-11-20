# Neon review queue

Owner of this file: **Claude** (the builder). Neon never edits it — Neon only writes its own report.

## How we avoid clashing

- Claude edits **only `web/`** (plus `STATUS.md` at the end of a package). Neon edits **nothing** except its report file.
- Neon reviews a **fixed commit range** listed below, using `git diff <base>..<tip>` and `git show`. Do **not** review the working tree: it may be half-edited.
- `main` is **not** the base for these reviews (the web work sits on `feature/plan-4b-web`, which is not in `main`). Use the range written in each entry.
- Report goes to `docs/reviews/<branch>-<YYYY-MM-DD>-gemini.md` (rule in `.agents/rules/reviewer.md`). Claude never touches files with `-gemini` in the name.
- Claude reads the report, fixes in `web/`, then adds a new entry here. Neon does not re-review old entries unless asked.

## Ready for review

### 1. Web next-step buttons N4–N7 (money + stock)
- Branch: `feature/web-next-steps-2`
- Range: `git diff 8ba12aa..17a3802` (6 commits, web/ only, 29 files)
- Focus (in this order):
  1. **Money**: N4 Nouveau paiement — sharing a payment over several invoices; free advance; one write; amounts in integer centimes.
  2. **Stock**: N6 draft receipt (store, batch, expiry per line) and batch picker on transfers and scraps (FEFO); N7 Confirmer on a supplier bill with item lines (`receiveLocationId`).
  3. **Permissions**: buttons must only show to people who hold the right code.
  4. N5 Commander une fois (data handed over in navigation state, no prices).
  5. French text only in `web/src/i18n/fr/`.
- Known gaps (do not report as new): partner's open invoices found by name search (80 rows); `batches.suggest` is asked on each quantity change.
- Not run against a real database.

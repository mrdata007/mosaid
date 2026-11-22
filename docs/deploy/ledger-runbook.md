# Ledger runbook: switching a real company on

One page. For the person who runs the server (we do it, not the customer). The ledger is off for every company until you do this. Nothing is posted before it, and nothing already filed with the tax office is rebuilt.

Do one company at a time. Pick a quiet hour: while the activation runs, every posting of that company waits.

## 1. Before you start (all must be true)

| # | Prerequisite | How to check |
|---|---|---|
| 1 | The accountant has **signed** the chart (`db/data/cgnc.csv`), the posting table (plan D4) and the VAT rules (plan D7), and the [Verify] register points are answered. | Signed paper or mail in the customer file. No signature, no go-live. |
| 2 | The **opening balance sheet** (last filed balance sheet) is ready to type: bank, cash, capital, equipment, loans, VAT accounts, old supplier and customer balances, stock. | Accountant has the figures. |
| 3 | The company is a **VAT payer**, so its cost basis must be `ht`. (`basis_conflict` otherwise.) The owner confirms, then run as the owner `app.set_company_cost_basis('ht')`. | Company setting. A company outside VAT keeps `ttc` and answers "no" to "recovers VAT". |
| 4 | The migration login can act as the app role. | `SELECT pg_has_role('erp_migrator','app_user','SET');` must return `true`. |
| 5 | The ledger tables are owned by `app_owner` (else `ANALYZE` is skipped inside the functions and activation becomes very slow). | `SELECT tablename, tableowner FROM pg_tables WHERE tablename LIKE 'ledger\_%' OR tablename IN ('fiscal_years','fiscal_periods','vat_returns');` every owner is `app_owner`. |
| 6 | If the database was loaded from a dump: `public.schema_migrations` is owned by `erp_migrator`. | `ALTER TABLE public.schema_migrations OWNER TO erp_migrator;` (without it the migration login gets `permission denied`). |
| 7 | Migrations are applied up to 0313 (`npm run migrate`, api). | Fresh `ledger_checks()` returns rows. |
| 8 | A backup is taken and tested. | Normal deploy backup. |
| 9 | `DATABASE_ADMIN_URL` (erp_migrator) is set on the server for the command below. | Never put it in a file in the repo. |

You need: the company id, the owner's user id, the books start date (first day of the fiscal year, from the certified closing balance of the year before, never mid-year), and a name for `--operator`.

## 2. Dry run first (changes nothing)

From `api/`, on the server:

```
npm run ledger-activate -- --company <company-uuid> --user <owner-uuid> --books-start 2026-01-01 --recovers-vat yes --dry-run --operator "<your name>"
```

It does everything, then rolls back. Read, with the accountant:
- **The checks.** Every row marked blocking must be 0 (`balanced`, `receivables`, `payables`, `events_posted`, stock rows, cheques, notes, `number_gaps` ...). Non-blocking rows are information.
- **The carry-in totals** per account (customers on 3421, suppliers on 4411, stock, cash, cheques in hand), and the per-partner differences if any. They must equal the old balances of the business documents.
- `opening_account` (8900) shows the opening balance that is still missing. Before the accountant types his entry it is not 0: that is normal here. It must be 0 before the first year can be closed.
- `expenses_on_default_account`: expense categories not yet mapped to an account (map them before month 1 is locked).

## 3. The real run

Same command without `--dry-run`. Keep the same `--event` if you must retry (same answers = same result).
It prints "activated" and writes one row in the staff journal with the operator name. Then run `ledger_checks()` once more (screen: Comptabilité, Verrouillage) and keep the printed totals.

## 4. If it fails

| Answer | Meaning | What to do |
|---|---|---|
| `ledger_mismatch` | A blocking check differs. Nothing was recorded. | Dry run again; read the check names and the per-partner list; fix the data (an unposted old document, a wrong opening, a missing item nature), never the ledger. Repeat from step 2. |
| `basis_conflict` | Owner says "recovers VAT" but the company cost basis is `ttc`. | Confirm the company is a VAT payer, set `ht` (prerequisite 3), dry run again. A company outside VAT answers "no" instead. |
| `ledger_cli_required` | The web wizard hit the 15 s API cut. | Not an error: run the command above on the server. It has no time limit. |
| `invalid_transition` | The ledger is already on, or it is paused (a paused company is switched back on with resume, not activation). | Check `ledger_activations` and `ledger_settings` for the company. Do not repeat a finished activation. |
| `permission denied` on `schema_migrations` or `ledger_*` | Prerequisite 5 or 6. | Fix owners, run again. |

**Pause and resume** (owner only, for hours, not months). If postings must stop while something is repaired: `ledger.pause` (`live = false`); the business keeps working without posting. During a pause documents dated before books start or in a locked month are refused, and item natures cannot change. After the fix: `ledger.resume` replays what was typed meanwhile, originals before reversals, and refuses to resume unless the checks are zero (`ledger_mismatch`).

## 5. After the activation: the accountant's opening entry

- **Journal AN**, dated `books_start`, by hand (`ledger.post_manual`): bank, capital, equipment, loans, reserves, VAT accounts (4455 on unpaid invoices, 3455, 3456) and the rest of the last filed balance sheet, against the opening account **8900**. AN takes no partner lines.
- **Old customer and supplier balances** that Mosaid does not hold as documents: **journal OD dated `books_start`, against 8900**, with the customer or supplier named on the line.
- Goods received before books start and not yet billed: the accountant decides (opening entry to 4417).
- The VAT hidden in old unpaid invoices: `ledger.opening_vat_set` (needed by the VAT return).
- Done when the checks row `opening_account` (8900) shows 0,00. Until then the bilan shows it on its own line "écart d'ouverture".
- Then: first month lock only when all blocking checks are 0.

## 6. Expected timings (PG 16, `docs/testing/2026-11-21-ledger-speed-pg16.md`)

| What | Measured |
|---|---|
| Pilot copy (189 opening invoices): dry run 1.7 s, real run 2.0 s | CLI wall time |
| Dry run, 5 000 events | about 9 s (was 17-46 s before the ANALYZE fix) |
| Dry run, 20 000 events | about 46 s on a busy PC (target under 60 s); real run 57-65 s |
| `ledger_checks()` | 0.1-0.5 s |
| Lock one month | under 1.1 s |
| VAT return read / declaration, 20 000 events, month 10 | 0.27 s / 0.89 s |

Above roughly 5 000 events always use the CLI (the API cuts at 15 s). Numbers depend on one machine and one data shape (plus or minus 2x). The ANALYZE speed-up works only when the tables are owned by `app_owner` (prerequisite 5). The pilot copy was too small to show the slow case: re-time on the real server before the first big company.

## 7. Never

Never delete or edit ledger rows (append-only, corrected by reversal entries). Never activate two companies at once. Never activate without a backup, or without the accountant's signature. Never put the admin database URL in a file in the repo.

---

## Proposals for the lead (not applied)

1. **Ledger on by default for new companies (plan Question 13).** Today a new company starts with the ledger off and needs this runbook. For a company with no history there is nothing to carry in: books start on the first day of the current fiscal year, one click, cost basis `ht` asked in the sign-up questions. Proposal: for companies created after the go-live date, turn it on at creation (activation with an empty history, instant), keep the runbook for existing companies. Conditions: the chart and D4 are signed first; the "VAT payer? yes / no" answer is asked at creation so `basis_conflict` cannot happen. Your call, because it makes every new customer carry a ledger and a month-lock duty.
2. **DECISIONS.md line:** "General ledger (0300–0313): postings are AFTER triggers inside the business transaction; a new money or stock event needs its builder, its source-event row and its area check in 0313; entries are append-only and corrected by reversal; no real company is activated before the accountant signs the chart, D4 and D7; activation of a company with history runs from the CLI."
3. **PROJECT.md line:** "Ledger built on branch night-shift/2026-11-20-ledger (migrations 0300–0313, block 0300–0329 held). Open before the first real company: accountant sign-off, Task 9 pilot dry run on corrected data, speed re-time on the server, Fable verdict on the whole branch."
4. **Before go-live (from the open items list):** decide whether `ledger.view` may show wage totals (it requires `costs.view`); PIN on `bills.reject`; a read op for declared returns; tighten `_ledger_is_pair` (0310).
5. **Pilot data finding:** the pilot company has only customer opening invoices (23,7 M MAD, no VAT split, no payables, no stock). The books would show a one-sided 8900 until the accountant supplies the rest. Needs the accountant's decision on the VAT split of the 189 openings.

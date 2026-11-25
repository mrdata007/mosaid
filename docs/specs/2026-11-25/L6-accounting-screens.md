# L6 — Accounting screens on the ledger, read-only (migrations 0610–0619)

Read against `origin/main` on 2026-11-25 (ledger migrations 0300–0329, `contract/src/ops/ledger.ts`, `api/src/registry/ledger.ts`).

## Goal
The accountant opens Plan comptable, Journaux, Écritures, Grand livre, Balance générale, Bilan and CPC, picks a period, and clicks from any figure down to the entry and the source document. Nothing on these screens writes.

## Key finding: the server side is already built
All reads exist and need `ledger.view` (owner only by default; requires vat/costs/stock value/payments/cash views):
| Screen | Existing op | Notes |
|---|---|---|
| Plan comptable | `ledger.accounts` | ~890 rows, tree by `parentId`, seeded for every company even when off |
| Journaux | `ledger.journals` | 7 fixed: VT AC BQ CS ST OD AN |
| Écritures | `ledger.entries` (journal, from, to, cursor, limit ≤ 1000) + `ledger.entry_get` | has `sourceType`, `sourceId`, `reversesId` |
| Grand livre | `ledger.account_lines` (one account, running balance, cursor) | |
| Balance générale | `ledger.trial_balance` (from, to, level) | opening / period / closing, debit and credit |
| Bilan / CPC | `ledger.balance_sheet` (asOf), `ledger.cpc` (from, to) | lines from `cgnc_report_lines`: section, ord, label, kind, amount |
| Period | `ledger.periods`, `ledger.settings` | fiscal years and months, open/locked |

The menu entries already exist as stubs in `web/src/apps/registry.ts` (`plan-comptable`, `journaux`, `ecritures`, `grand-livre`, `balance-generale`, `bilan`, `compte-resultat`). No web code calls these ops yet. So this lane is mostly web.

## When the ledger is off (every company today)
Each screen reads `ledger.settings` first.
- **Never activated** (`live = false`, `booksStart = null`): Plan comptable and Journaux show their real content (they are seeded) under a blue note "La comptabilité générale n'est pas encore activée. Ce plan est celui qui sera utilisé." Écritures, Grand livre, Balance, Bilan, CPC show an explanation panel, NOT a table of zeros (a zero Bilan would look like a real statement): what the screen will show, and "Activation faite par Mosaid avec votre comptable". No activation button here.
- **Paused** (`live = false`, `booksStart` set): all screens show data, with an amber banner "Comptabilité en pause : les nouvelles pièces ne sont plus écrites."
- **Live**: normal.
- No `ledger.view`: menu entries hidden.

## Exact behaviour
1. **Period selector** (shared by all screens, kept in the URL `?from=&to=`, remembered for the session): fiscal year (from `ledger.periods`), then month / quarter / whole year / custom dates. Default: current fiscal year to today. Shows a lock icon on locked months. Bilan uses `to` as its date.
2. **Plan comptable**: tree by class 1–8, expand/collapse, search by code or name, badges "technique", "inactif", "client/fournisseur". Click a postable account → Grand livre.
3. **Journaux**: 7 cards/rows with entry count and total for the period → Écritures filtered.
4. **Écritures**: filters journal, period, account, customer/supplier, source type, text (label or number), amount range. Columns: date, journal, number (or "provisoire" before the month is locked), label, total, source. "Charger plus" (cursor), 200 per load. Row → entry detail: lines (account, label, debit, credit, partner), totals, "extourne de / extournée par", button "Ouvrir la pièce".
5. **Grand livre**: pick an account (or arrive from Balance / Plan): opening balance, lines with running balance, period totals, closing balance. Row → entry.
6. **Balance générale**: level picker (class, 2, 3, 4 digits, full detail), 6 amount columns, totals row; debit total must equal credit total, else a red line "écart". Row: group → same screen one level deeper under that code; postable account → Grand livre.
7. **Bilan**: Actif and Passif, columns "Exercice" and "Exercice précédent" (second call at the previous year end). Total actif = total passif shown as a green tick or a red difference. **CPC**: same two columns. Line → Balance filtered to the accounts behind it (needs 0611).
8. **Drill-down to the source**: `sourceType` mapped in ONE file to a record kind (invoice, supplier bill, payment, supplier payment, expense, stock movement, cash move/count, VAT return, manual entry…). Link drawn only if the person may open that screen (existing `record-links.ts` rule); otherwise plain text. Unknown type: plain text, never a dead link.
9. Amounts arrive as exact strings: format with `BigInt`, never `Number`. Display "1 234 567,89".

## Data model (small, all read functions, SECURITY DEFINER, `ledger.view`)
- **0610** `app.ledger_entries_search(journal, from, to, account_id, partner_kind, partner_id, source_type, text, min, max, after, limit)`: same order and cursor as `ledger_entries_list`. Op `ledger.entries` gains these optional inputs (old calls unchanged).
- **0611** `app.ledger_report_line_accounts(statement, ord, as_of / from, to)`: the account codes and amounts behind one Bilan / CPC line, from `cgnc_report_lines` prefixes, so the drill-down total equals the line.
- **0612** `app.ledger_source_ref(source_type, source_id)`: a human reference ("Facture 2026/0012", "Paiement …") only when the caller may read that document; added to `ledger.entry_get` as `sourceRef`.
- No table, no write, no change to posting. Functions must not lock or create rows (they run READ ONLY, like 0310).

## API ops
Changed: `ledger.entries` (optional filters), `ledger.entry_get` (+ `sourceRef`). New: `ledger.report_line_accounts`. All `ledger.view`, no PIN (reads). Files: `contract/src/ops/ledger.ts`, `api/src/registry/ledger.ts` (this lane only).

## Screens (FR + AR, 375 + 1440)
- **Desktop 1440**: dense tables, sticky header and totals, Bilan in two columns side by side, right-aligned tabular numbers.
- **Phone 375**: period selector as a bottom sheet; tables become cards (code + name, then debit / credit / balance); Bilan stacked Actif then Passif; Balance shows closing balance first, the other 4 amounts on tap.
- **AR**: layout mirrored, screen texts in Arabic. Account names, journal names and Bilan/CPC line labels stay in French inside `<bdi dir="ltr">` (CGNC wording is the legal reference; no Arabic chart exists in the database). Amounts left-to-right.
- No export or print button in this lane (comes from L4's report route afterwards).

## Files this lane owns
`web/src/apps/comptabilite/ledger/**` (new: `screens.ts`, `period.tsx`, `plan.tsx`, `journaux.tsx`, `ecritures.tsx`, `grand-livre.tsx`, `balance.tsx`, `bilan.tsx`, `cpc.tsx`, `source-links.ts`, `off-state.tsx`, `ledger.css`, `fixtures.ts`, `__tests__/`), `web/src/i18n/{fr,ar}/` new namespace `ledger.json` + `web/src/i18n/ns/ledger.ts`, `web/e2e/comptabilite-ledger.spec.ts`, `contract/src/ops/ledger.ts`, `api/src/registry/ledger.ts`, `api/test/ledger-screens.test.ts`, `db/migrations/0610–0612`, `db/test/ledger-read-*.test.ts`. Not: other files of `web/src/apps/comptabilite/` (L4 edits `rapports.tsx`, `releve.tsx`).

## Lead changes needed first
1. `web/src/apps/registry.ts`: turn the 7 stubs live, each with `needs: ['ledger.view']`, and a `screenLoaders` entry to `./comptabilite/ledger/screens`. Menu labels in `compta.json`.
2. `web/src/i18n` index: register namespace `ledger`.
3. `api/test/read-ops.ts` + plan lists for `ledger.report_line_accounts`; `web/e2e/mock-api.ts` for the ledger reads.
4. `web/src/apps/record-links.ts`: kinds missing for ledger sources (expense, stock movement, cash move).
5. A test company with the ledger activated on the test server (`npm run ledger-activate`, after a backup), for Gemini.

## Tests
- **db**: search filters each narrow correctly and keep cursor order with 2,500 entries; `report_line_accounts` sums to the Bilan/CPC line for every line of a seeded year; `source_ref` hidden without the document's right; all functions run in a READ ONLY transaction; other company's ids → nothing; without `ledger.view` → `forbidden_role`.
- **api**: old `ledger.entries` input still valid; outputs match schema; ledger off → reads answer empty/seeded data without error.
- **web unit**: off state (three cases), period selector maths (fiscal year not starting in January, quarter bounds), BigInt formatting above 2^53, balance equality check, tree search, drill-down links per source type and without rights.
- **Playwright** (375 + 1440, FR + AR): each of the 7 screens with fixtures (live) and the off state; Balance → Grand livre → Écriture → pièce.

## Done when
On a ledger-live test company an accountant goes Bilan → line → Balance → Grand livre → entry → invoice without a dead end; on a ledger-off company every screen explains itself; totals on screen equal `ledger.trial_balance` to the centime; all tests green.

## Risks
- Bilan/CPC are "working views", not the official liasse (no Brut / Amortissements / Net columns, no CPC "exercices précédents" column). The accountant must sign the layout before anyone calls it a Bilan to a client.
- No real company has the ledger live, so real-data bugs appear only after the first activation.
- `ledger.view` reaches costs and wages totals: giving it to an outside accountant is Ali's call.

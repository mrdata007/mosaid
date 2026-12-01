> **STATUS 2026-11-21: BLOCKED. Do not build from this draft.** It was written on a stale checkout (migrations end at 0113; main ends at 0224) and it duplicates and contradicts the reviewed ledger plan on main (`docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md`). See `docs/reviews/accounting-architecture-2026-11-21-opus.md`. To be rewritten from `main` as an extension of that plan.

# Accounting architecture — ledger, accountant export, bank matching, payroll, e-invoicing

*Date: 2026-11-21 · Author: Fable 5.2 (architect) · Status: DESIGN ONLY, waiting for review. No code, no migration, no spend comes from this file.*
*Basis: Ali's decision of 2026-11-21 (DECISIONS.md, last row) which reverses the v1 non-goal "full general-ledger accounting / tax returns".*

Legend: **[Fable]** = decision made here, open to the reviewer. **[Verify]** = legal or official fact not confirmed from an official source; each names where to check. **[Ali]** = already decided by Ali.

---

## For Ali — 5 lines

1. **The books write themselves.** Every invoice, bill, payment, cheque, expense and payslip you already confirm will also write its accounting lines, alone, with the Moroccan chart of accounts. Nobody types an accounting entry for daily work; the accountant only checks, corrects and closes the month.
2. **Your daily work is never blocked by accounting.** If an account is missing or a month is closed, the invoice still goes out; the accounting line waits in a "to fix" list for the accountant. A closed month can never change again.
3. **Bank, pay and tax all end in a file a person uploads.** Bank statement in (PDF, Excel, photo) and matched for you to tick; payslips computed by code from dated official rates; files produced for the accountant, the CNSS (Damancom) and the tax office. Mosaid never files anything by itself and never logs in to a government site.
4. **Three things are not known yet and I could not confirm them:** the tax office's final e-invoice rules (not published), the exact pay rates and file layouts (only blogs agree, not official pages), and which software your accountant uses. Everything legal sits in dated tables with a "checked by the accountant" tick; pay and tax files stay blocked until that tick exists.
5. **Size: about 6 plans the size of Plan 3, in 6 phases; 4 can run at the same time.** No new paid service is needed to build it. Possible later costs: a signing certificate for e-invoices (yearly fee, amount unknown) and the accountant's hours for checking. Eight questions for you are at the end; three of them block the start.

---

## 1. What exists today, and what is missing

Checked in the repo on 2026-11-21 (branch `feature/web-next-steps-2`, last migration `0113`).

| Area | Exists | Missing |
|---|---|---|
| Sales | `invoices` / `invoice_lines` (invoice, credit note, opening; gap-free, immutable, 3 amounts per line, UBL-ready fields, `invoicing_live` switch) — 0029, 0035, 0077 | accounting lines, DGI submission |
| Purchases | `supplier_invoices` (+ lines, credit notes, openings, amounts as printed) — 0026 | charge account per line |
| Money | `payments` (in / out; cash, cheque, transfer, LCN; status history), `payment_allocations`, `cash_movements`, manual `bank_balance_entries` — 0032, 0033 | bank accounts, statements, other payments (tax, CNSS, wages) |
| Expenses, VAT | `expenses`, `expense_categories`; `app.vat_summary` (by document date) and `app.vat_settled_summary` (by money date), both with stable months — 0034, 0036 | VAT regime, declaration, deduction list |
| Stock | append-only `stock_movements`, CMUP in `item_costs`, company `cost_basis` ttc / ht — 0006, 0016 | link to the ledger |
| People | `employees` (worker_kind, pay_basis mois / jour / heure / tache, day rate, CIN, CNSS number), `attendance_sheets` / `attendance_days` (validated roll calls), `timesheet_lines` — 0080, 0066 | contracts, pay runs, payslips, advances, leave, rate tables |
| Platform | permissions catalogue + role templates, audit trigger, gap-free counters, date guards, `client_events` idempotent wrappers, encrypted Drive files, AI switches per document type, pdfkit PDFs | — |

`db/gaps/comptabilite.md` already says it: "no general ledger … stub until Fable writes a ledger data plan". This is that plan's architecture. Note: construction decision C-7 ("Mosaid counts days, computes no contribution") is replaced for payroll by Ali's 2026-11-21 decision; pointage itself is unchanged and becomes a payroll input.

---

## 2. Overall shape

### 2.1 Principles [Fable]

1. **Documents stay the truth; the ledger is derived from them.** Existing document tables and functions are not rewritten. Each posted document produces journal entries through one deterministic rule per document type. Every entry points back to its source (`source_type`, `source_id`, `source_event`).
2. **Operations never wait for accounting.** A posting that cannot be made (no account mapped, rule error) is kept in a visible queue with an error code; the document is still posted. The month cannot be closed while its queue is not empty.
3. **Two states for an entry: provisional, then validated.** Provisional entries (the accountant's "brouillard") in an open month are derived data: when a mapping is corrected they are re-derived (replaced by the definer function, old rows kept in `audit_log`). Validated entries are immutable for every role, `app_owner` included; fixes are reversal entries in an open month. The legal document itself was already immutable from its own posting.
4. **A closed month never changes.** A source event dated inside a locked month is posted on the first open day, keeping the document date in `doc_date`. Same rule for VAT months (this is what 0036 "stable months" already does for the VAT sheets).
5. **Same house pattern:** plain tables in `public` with prefixes `gl_`, `bank_`, `pay_`, `einv_`; writes only through `SECURITY DEFINER` functions in `app`; RLS with company term + permission; audit trigger on every table; integer centimes; error codes; `_once` wrappers with `client_events` for app writes; step-up PIN for anything that validates, locks, pays or files.
6. **No new service.** PostgreSQL 16 + the existing API + pdfkit. One free npm library may be needed later for XML signing (decided in phase F2, after the DGI spec). No pg extension (no `pg_trgm`, no `pgcrypto`: `sha256()` is in core).
7. **The AI proposes at the edges only:** reading a scanned bank statement, suggesting an account for an unclassified line. It never computes a rate, a total, a payslip or a tax figure, and nothing it reads enters the books before a person confirms.

### 2.2 How auto-posting works [Fable]

Options compared:

| Option | For | Against | Verdict |
|---|---|---|---|
| A. Call a posting function inside each existing posting function | explicit | about 25 large functions restated again (some already restated 3 times: 0029 → 0035 → 0076 → 0077); high regression and merge-conflict risk with parallel branches; a ledger error would roll the invoice back | rejected |
| B. Background worker reading an outbox | fully decoupled | no scheduler exists on the server yet; books lag behind | rejected for now |
| **C. Thin trigger → queue row → poster run in the same transaction inside a savepoint** | no existing function edited; every write path covered (AI path, `_once` wrappers, importer); atomic with the document when it succeeds; never blocks when it fails | hidden coupling (answered by one registry table + a meta-test); small cost per write | **chosen** |

Mechanics:

- `gl_source_events` (the queue and the idempotency key): `(company_id, source_type, source_id, event, business_date, status queued|posted|skipped|error, error_code, entry_id, rule_code, rule_version)`, `UNIQUE (company_id, source_type, source_id, event)`.
- One generic trigger function `app.tg_gl_event()` on the event tables: `invoices` (status → posted), `supplier_invoices` (→ confirmed), `payments` (insert; status change), `payment_allocations` (insert; release → lettrage only), `expenses` (→ confirmed; cancelled), `cash_movements` (insert of kinds opening, to_bank, from_bank, count_adjustment only), and the new `pay_runs`, `misc_payments`, `tax_declarations`. It inserts the queue row, then — only when the company's `accounting_mode` is not `off` — calls `app._gl_post_event(id)` inside a `BEGIN … EXCEPTION` block (savepoint). Any error becomes `status = 'error'` + code; nothing is raised to the document.
- **Stock movements are not posted one by one** (see 3.6).
- **No counter lock on the hot path:** entry numbers are given at validation (3.3), so the poster only inserts rows and takes a *shared* advisory lock `gl:<company>`; month lock and validation take the *exclusive* one. GL work therefore sits after "cash register" in the lock order and cannot deadlock with stock or cash locks.
- `app.gl_retry_queue(period)` (ledger.post) re-runs errors after the accountant fixes the mapping. `app.gl_rederive(source)` replaces a provisional entry. `app.gl_backfill(from_date)` builds entries for history when a company switches accounting on (events are created from existing documents, in date order).
- Meta-test: every table in the closed list `GL_EVENT_TABLES` has the trigger; every `source_type` has exactly one rule function and one row in the mapping table of section 4; a posted document of each type yields a balanced entry.
- `accounting_mode` per company in `gl_settings`: `off` (default, nothing happens) → `shadow` (entries written, visible only with `ledger.view`, nothing enforced; used for the parallel run with the accountant) → `live` (month close enforced). Owner-only switch, like `invoicing_live`.

Offline rules are untouched: phones create drafts; only server-side posting / confirming fires events.

---

## 3. General ledger data model

### 3.1 Tables [Fable]

| Table | Key columns | Notes |
|---|---|---|
| `cgnc_accounts` (global, read-only) | `code`, `name`, `class` 1–8, `rubrique`, `kind`, `verified` | The standard chart, same 4 columns as Ali's reference workbook (N° de compte, Nomenclature, Classe, Rubrique; about 1 240 rows, 2–5 digit codes). Loaded from an official text, **not** from Ali's file. `verified = false` until the accountant signs it. [Verify: CGNC, loi 9-88 and its plan comptable, from the Conseil National de la Comptabilité / Bulletin Officiel] |
| `gl_accounts` | `company_id`, `code` (digits, length set per company), `name`, `cgnc_code`, `is_control` (customer / supplier / none), `lettrable`, `active` | Copied from the template by `app.gl_setup()`; the company adds sub-accounts (same prefix). An account with entries is never deleted, only deactivated. |
| `gl_journals` | `code`, `name`, `kind` (sales, purchases, bank, cash, instruments, payroll, stock, misc, opening), `bank_account_id` / `cash_register_id` | Defaults: VT, AC, one BQn per bank account, one CAn per cash register, EF (cheques / effets en portefeuille), PA, ST, OD, AN. |
| `gl_fiscal_years` | `start_date`, `end_date`, `status` open / closed | First year may be short or long. |
| `gl_periods` | `fiscal_year_id`, `month`, `status` open / locked / validated, who / when | `locked` can be reopened (ledger.close + reason + PIN, audited); `validated` never. |
| `gl_entries` | `journal_id`, `entry_date`, `doc_date`, `period_id`, `status` provisional / validated, `entry_no` (NULL until validated), `piece_ref` (the document's printed number), `piece_file_id`, `origin` auto / manual / import / opening / closing, `source_type`, `source_id`, `source_event`, `reverses_entry_id`, `rule_code`, `rule_version`, `hash`, `prev_hash` | `UNIQUE (company, source_type, source_id, source_event)` makes posting idempotent. |
| `gl_entry_lines` | `entry_id`, `position`, `account_id`, `partner_kind` customer / supplier / employee, `partner_id`, `label`, `debit_centimes`, `credit_centimes`, `project_id`, `vat_rate_bp`, `due_date`, `instrument_ref`, `bank_line_id`, `letter_code`, `lettered_on` | One of debit / credit is 0, both ≥ 0. Control accounts require a partner. |
| `gl_account_map` | `role_key`, `qualifier`, `account_id`, `valid_from` | Account determination: a **closed list of role keys** (e.g. `receivable`, `sales.goods`, `vat.collected`, `expense_category:<id>`, `bank:<id>`, `suspense`). Rules are code; accounts are data. |
| `gl_line_classes` | `source_type`, `source_line_id`, `account_id`, set by / at | The accountant's classification of one purchase / expense line; used on re-derive and offered as the default for the same supplier next time. |
| `gl_settings` | `accounting_mode`, `account_code_length`, `fy_start_month` | One row per company. |
| `company_tax_settings` (dated) | `valid_from`, `vat_regime` encaissement / debit, `vat_period` monthly / quarterly, `recovers_vat` | Never a column that is overwritten: a new dated row. |
| `bank_accounts` | `name`, `bank`, `rib_enc`, `rib_last4`, `gl_account_id`, `journal_id`, `active` | Needed by the ledger (one 5141x per account) and by phase D. `payments` gets a nullable `bank_account_id` (transfer / cheque / LCN); default = the company's main account. |
| `misc_payments` | `kind` tax_vat / cnss / ir / wages / bank_fee / other, `amount`, `method`, `bank_account_id` or `cash_register_id`, `counter_role`, number | "Autres paiements": money that is neither a customer / supplier payment nor an expense. Posted like a payment; needed for bank matching to be complete. |

Integrity: entries are written only by `app._gl_write_entry(jsonb)`, which refuses an unbalanced entry (`unbalanced_entry`), an inactive account, a control account without partner, or a date in a locked month for manual entries. A deferred constraint trigger re-checks debit = credit at commit [check on PGlite in the first task; else the writer + `app.gl_integrity()` run at every lock].

### 3.2 Periods, locking, numbering, tamper evidence [Fable]

- **Lock a month** (`ledger.close`, PIN): refuses while the month has queue errors, unbalanced control accounts (3.7) or unconfirmed bank matches flagged "blocking" by the accountant. After the lock, no entry may be dated in it.
- **Validate a month** (`ledger.close`, PIN, usually the accountant): gives `entry_no` per journal and fiscal year, gap-free, in `(entry_date, created_at)` order, through the existing `document_counters`; sets `status = 'validated'`; computes `hash = sha256(prev_hash || canonical entry text)` per journal. Irreversible. This is the "final validation date" that the CNC FEC notice asks for [Verify: CNC avis n° 24, July 2023, exact wording — seen only through Sage Maroc's summary].
- **Close a year:** all 12 months validated → result entry (classes 6 / 7 to the result account) proposed for the accountant → opening entry (AN) of the next year generated from balance-sheet accounts, with one line per open item on control accounts. [Verify: closing mechanics and result accounts with the accountant; the CGNC text]
- Entries are chronological without blanks and are never altered after validation [Verify: loi 9-88 art. 22 on irreversibility and 10-year retention; CGI art. 211].

### 3.3 Opening balances [Fable]

- **Source of truth for partner detail:** the existing opening open items (0042: `opening_ref`, one row per unpaid Odoo invoice / bill). They are not posted twice.
- **Flow:** the accountant gives the closing trial balance of the previous year (Excel / CSV: account, debit, credit) → imported as a *draft* AN entry (import report first, dry run, idempotent, as the Odoo importer does) → machine checks: debit = credit; balance of each customer / supplier control account in the file = sum of our opening open items for that side (else `opening_mismatch`, listed partner by partner) → a person confirms → AN entry written, control-account lines exploded one per open item.
- **Until the balance arrives:** openings (partners, cash registers, stock) post against the `suspense` role so the ledger balances; the AN import clears the suspense. A non-zero suspense blocks validation of the first month.
- **From Odoo:** `tools/odoo-import` gains a "balance générale" import from Odoo's own export (read-only, no API key, same rules as the 2026-11-17 decision). Odoo's Moroccan chart already uses CGNC codes; the mapping file is shown to the accountant before the load.

### 3.4 Analytic link [Fable]

- `project_id` on entry lines of classes 6 and 7, copied from the document line (invoice line → order → project; supplier-invoice line; expense; payroll split by validated attendance / timesheets). A tender or a chantier is already a project, so no second analytic axis.
- The project sheet (`app.project_actuals`) stays the management view; the ledger gives the accounting view. A reconciliation read explains the gap (mainly labour: hourly cost on the sheet vs. payroll in the ledger). They are not forced equal.

### 3.5 VAT regime [Fable]

- Per-document postings are **the same under both regimes**: invoiced VAT to the "TVA facturée" account, purchase VAT to "TVA récupérable". The regime only changes **which month's declaration picks the VAT up**, and that is computed from the two functions that already exist: `app.vat_settled_summary` (encaissement: when money really moved) and `app.vat_summary` (débit: document date).
- `tax_declarations` (period, regime used, lines per rate and side, status draft → validated): the worksheet is computed by code; a person validates (`tax.declare`, PIN); validation writes one OD entry (TVA facturée due / TVA récupérable deductible → TVA due or crédit de TVA) and locks the VAT month. Under encaissement the remaining credit on "TVA facturée" must equal the VAT inside open receivables — a control check.
- Outputs: the declaration figures to copy into SIMPL-TVA, and the **relevé de déductions** (list of purchase invoices: supplier, IF / ICE, invoice number, date, HT, VAT, payment method and date) as Excel and as the DGI's EDI XML.
- [Verify: which regime is the default — CGI art. 95; one firm says encaissement is the common-law regime and débit the option, two blogs say the opposite. Source: CGI 2026 on tax.gov.ma]
- [Verify: monthly vs quarterly threshold (1 000 000 DH cited), filing deadline (end of month vs the 20th), when purchase VAT becomes deductible and for which payment methods — CGI art. 101, 108, 110, 111; SIMPL-TVA EDI "cahier des charges" for the relevé de déductions on tax.gov.ma → Téléservices]
- [Verify: VAT withholding at source in force since 2024-07-01 (finances.gov.ma notice): matters for customers that are public bodies, i.e. the tender pilot. Not designed here; see open question 7]
- [Verify: stamp duty on invoices paid in cash; dated parameter, not built until confirmed — CGI art. 252]

### 3.6 Stock and cost of sales vs the CMUP ledger [Fable]

- CGNC books charges **by nature**, and Moroccan SME accounting is usually periodic for stock. So: purchases are booked as purchases when the supplier invoice is confirmed; **stock movements write no entry**; at each month lock the system proposes **one stock-variation entry per stock family** = value at month end − value at month start, read from the CMUP ledger (journal ST). The accountant confirms it.
- No double count: production consumption, transfers, scrap and price-difference revaluations all live inside the CMUP value, so they reach the ledger once, through the variation.
- The amount of a purchase line follows the company's existing `cost_basis`: `ht` (recovers VAT) → HT to the purchase account + VAT to "TVA récupérable"; `ttc` (does not recover) → the whole TTC to the purchase account. The GL needs `items.accounting_kind` (goods / raw material / consumable / finished product / service), a new column with a safe default from how the item is used.
- Closing helpers (proposals a person confirms, reversed on day 1 of the next month): goods received not invoiced (posted receipts without a confirmed bill), goods delivered not invoiced.
- [Verify with the accountant: periodic method accepted for the pilot; accounts for stock variation of goods, materials and finished products]

### 3.7 Control checks (run at every lock, and as tests) [Fable]

| Check | Must hold |
|---|---|
| Trial balance | total debit = total credit, per entry and per month |
| Customers | balance of the customers control accounts (incl. cheques / effets in hand per rule) = `app.receivables_aging` total + pending instruments − unallocated, as of the month end |
| Suppliers | same with `app.payables_aging` |
| Cash | each cash account balance = `cash_register_balances` |
| Bank | ledger bank balance + unreconciled items = last confirmed statement closing |
| Stock | stock accounts = CMUP stock value at the last variation entry |
| VAT | (encaissement) "TVA facturée" remaining = VAT inside open receivables |
| Payroll | net-pay account balance = validated payslips not yet paid; advances account = `salary_advances` outstanding |

A failed check blocks the lock and shows the difference with the documents behind it.

---

## 4. Document → journal entries

Account codes below are the usual CGNC codes **from memory**; all are [Verify: CGNC plan comptable + the accountant] and none is hard-coded: each is a `gl_account_map` role. "Clamp" = dated on the first open day if the month is locked.

| # | Source event | Journal · date | Debit | Credit | Reversal / correction |
|---|---|---|---|---|---|
| 1 | Sales invoice posted | VT · invoice date | 3421 Clients [customer] TTC | 711x / 712x sales per line kind, HT, with project; 4455 TVA facturée per rate | none: credit note (#2) |
| 2 | Sales credit note posted | VT · its date | sales account (or 7119 / 7129 rebates) HT; 4455 VAT | 3421 [customer] TTC | lettered with the invoice it corrects |
| 3 | Customer / supplier / cash / stock opening | AN | per 3.3 | per 3.3 | AN import replaces suspense |
| 4 | Customer payment, cash | CAn · paid on | 5161 Caisse [register] | 3421 [customer] | payment cancelled → mirror entry on the cancel day |
| 5 | Customer payment, transfer | BQn · paid on | 5141 Banque [account] | 3421 [customer] | cancelled → mirror |
| 6 | Customer cheque: recorded | EF · paid on | 5111 Chèques à encaisser | 3421 [customer] | bounced / cancelled → mirror of this line (customer owes again; matches allocation release in 0033) |
| 6b | … cleared | BQn · bank date | 5141 [account] | 5111 | cleared → bounced later: mirror both |
| 7 | Customer LCN: recorded | EF · paid on | 3425 Clients, effets à recevoir [customer] | 3421 [customer] | bounced → mirror |
| 7b | … deposited / cleared | EF / BQn | 5113 Effets à l'encaissement, then 5141 | 3425, then 5113 | as 6b |
| 8 | Supplier invoice confirmed | AC · invoice date (clamp) | 6111 / 6121 / 6122 by item kind, or the line's classified charge account, else `suspense`; 3455 TVA récupérable (as printed) when `recovers_vat` | 4411 Fournisseurs [supplier] TTC | none: supplier credit note (#9) |
| 9 | Supplier credit note confirmed | AC · its date | 4411 [supplier] | purchase / rebate account; 3455 | — |
| 10 | Supplier payment, cash / transfer / own cheque | CAn / BQn · paid on | 4411 [supplier] | 5161 or 5141 (own cheque: bank credited at issue, shown as outstanding in the reconciliation) | cancelled / bounced → mirror |
| 11 | Supplier LCN issued, then cleared | EF, then BQn | 4411; then 4415 Effets à payer | 4415; then 5141 | mirror |
| 12 | Expense confirmed | CAn or BQn · expense date | charge account of its category (HT), 3455 VAT as printed when deductible for that category | 5161 or 5141 | expense cancelled → mirror on the cancel day (as 0036 does for VAT) |
| 13 | Cash to bank / bank to cash | CAn · date | 5141 / 5161 | 5161 / 5141 | — |
| 14 | Cash count difference | CAn · date | cash or "écart de caisse" account | the other | — |
| 15 | Month lock: stock variation | ST · month end | stock account (3111 / 3121 / 3151) or variation account | variation account (6114 / 6124 / 7132) or stock account | next month's entry is a new delta; never edited |
| 16 | Pay run validated | PA · month end | 6171 wages (gross, split by project); 6174 employer charges | 4432 net pay; 4441 CNSS + AMO (both shares); 4452 IR withheld; 3431 advances recovered | reversal payslip in a later run → mirror lines |
| 17 | Salary advance paid | CAn / BQn · date | 3431 Avances au personnel | 5161 / 5141 | — |
| 18 | Other payment (wages, CNSS, IR, VAT, bank fee) | BQn / CAn · date | 4432 / 4441 / 4452 / 4456 / 6147 | 5141 / 5161 | cancelled → mirror |
| 19 | VAT declaration validated | OD · period end | 4455 (due part) | 3455 (deductible part); 4456 TVA due — or debit 3456 crédit de TVA | none; an error is corrected in the next declaration |
| 20 | Manual entry (depreciation, provisions, IS, capital …) | OD · chosen date | typed by the accountant (`ledger.post`, PIN) | typed | reversal entry only |
| 21 | Payment allocation / release | no entry | — | — | sets / clears `letter_code` on the two partner lines once they balance |

Not posted on purpose: quotes, orders, delivery notes, receipts (until invoiced; see closing helpers), production runs, stock transfers, drafts and proposals of any kind, cash rows written by a payment or an expense (the document posts, not the cash row). Tender guarantees and retention (3423) wait for the décompte work in the tender plan.

---

## 5. Accountant export

**What I could confirm:** nothing official says which software Moroccan fiduciaires use. Sage is the reference Ali named and Sage Maroc itself states that CNC avis n° 24 (July 2023, with the DGI) requires accounting software to produce a "Fichier des Écritures Comptables" with these items: journal code and label, sequential entry number, posting date, account number and label, auxiliary account number and label, document reference and date, entry label, debit, credit, lettrage and its date, validation date, currency amount and currency. Sage 100 imports text / CSV through a "format paramétrable" (Sage community, French forum; not Morocco-specific). [Verify: the text of CNC avis n° 24 and CGI art. 210 / 211 / 145 for the exact columns, separator and encoding; ask the pilot's fiduciaire for one sample import file from their own tool]

Design [Fable]:

- **One canonical dataset** (`app.export_journal(period)`): one row per entry line with the FEC items above. Every format is a rendering of it; no format has its own query.
- **Export profiles are data** (`export_profiles`: columns and order, separator, encoding, date format, decimal sign, account padding length, journal-code and partner-code mapping). Shipped profiles: (1) Excel workbook — journal, balance, grand livre, partner balances, with live SUM formulas for the totals; (2) FEC-style text file; (3) "Sage 100 paramétrable" starter profile that the fiduciaire adjusts once. Ciel / EBP: a new profile row, no code, when a fiduciaire asks.
- **Pièces:** a ZIP with one PDF per entry (the invoice PDF, the supplier bill photo, the bank statement page), named by `piece_ref`, plus an index CSV. Files come from Drive (decrypted by the API for holders of `ledger.export` only).
- `export_batches`: who exported which month, when, profile, checksum of each file, entry range. A month exported after validation always gives the same bytes.
- Payroll journal is exported **aggregated** (no line per employee).
- **Acceptance ("accepts one month without re-keying"):** the accountant imports the month into their software; their trial balance equals ours to the centime; zero entries typed by hand except their own closing ODs; they sign a one-page check sheet stored in Drive. Until then the profile is marked "not accepted".

---

## 6. Bank statement import and matching

### 6.1 Flow [Fable]

1. **Upload** (`bank.import`): PDF, Excel / CSV or photo → stored as an encrypted Drive file in a locked folder `Finance / Relevés`.
2. **Extraction, cheapest first:** a `StatementSource` plug-in interface `parse(file) → { accountRef, periodFrom, periodTo, opening, closing, lines[] }`. Order: (a) Excel / CSV template per bank, no AI; (b) PDF with a text layer, parsed by code per bank layout, no AI; (c) scanned PDF / photo → AI extraction (document ladder already decided: cheapest model that passes), only when the company's `bank_statement` AI switch is on. All three give a **proposal**, never posted data.
3. **Machine checks (code, blocking):** opening + sum of lines = closing; running balance per line when printed; dates inside the period; opening = previous statement's closing for that account; duplicate lines against earlier statements (hash of date, amount, label). A failed check → statement stays `needs_check` with the exact gap in MAD; a person fixes or re-uploads. No matching before the statement balances.
4. **Auto-match (code, deterministic, explainable):** per line, candidates from open treasury items, scored:

| Signal | Rule | Weight |
|---|---|---|
| Amount | exact to the centime (required for any automatic proposal) | gate |
| Cheque / LCN number | instrument number found in the bank label | strong |
| Date window | transfer: ±3 days of `paid_on`; cheque: from its date to +15 days; LCN: due date −2 / +5 days (values are dated parameters per company) | medium |
| Name | partner name tokens found in the label (normalised, in the API code; no pg extension) | medium |
| Remise | one bank credit = sum of cheques marked "deposited" the same day | strong |
| History | same label pattern confirmed before → same partner / category | weak |

   Candidates: customer / supplier payments not yet matched, cash-to-bank moves, `misc_payments`, payroll payments. One line may match several items (remise) and one item several lines (split) — the match table carries amounts.
5. **Confirm** (`bank.reconcile`): a list with the bank line beside what the system found, score shown as green / orange, ✓ / ✗ per line; "confirm all green" asks the PIN once. Confirming a cheque / LCN line calls the existing `set_payment_status(cleared, bank date)` — which already drives allocations, the VAT-settled month and (new) entry 6b. Confirming never edits a payment's amount.
6. **Unmatched line → create from the line:** customer payment received, supplier payment, expense paid by bank (fees, with category), other payment (tax, CNSS, wages), transfer between own accounts — each opens the existing dialog pre-filled; a person confirms through the normal op. Spoken prompt for the owner stays as in design §6.6.
7. **Reconciliation state:** the ledger bank lines carry `bank_line_id`. Report "état de rapprochement": ledger balance + outstanding items = statement balance. The dashboard's bank figure becomes the last confirmed statement closing with its date (manual `bank_balance_entries` stays as the fallback).

### 6.2 Tables

`bank_statements` (account, period, opening, closing, file, source kind, extraction model / parser, check result, status proposed → needs_check → balanced → reconciled), `bank_statement_lines` (op date, value date, raw label, signed amount, extracted ref, running balance, hash, status unmatched / proposed / matched / ignored-with-reason), `bank_matches` (line, target type and id, amount, score, signals jsonb, proposed by rule / ai, confirmed by / at, undone by / at). Statements and lines are immutable once `balanced`; a wrong statement is voided as a whole and re-imported; a confirmed match is undone by an explicit op (audited) while the month is open.

LCN discounting at the bank, loans and overdraft interest schedules: not designed; they arrive as unmatched lines → other payment.

---

## 7. Payroll

### 7.1 Rate tables [Fable]

- `legal_parameters` (global, read-only for the app; written only by the admin CLI, like `set-plan`): `code`, `valid_from`, `valid_to`, `value jsonb`, `source_url`, `source_date`, `verified_by`, `verified_at`. One row per value per period; a new rate is a new row, never an update.
- `company_pay_parameters` (dated, per company): work-accident insurance rate, pension / mutual schemes, usual hours per month, overtime policy.
- `pay_rubrics` (per company, seeded from a template): code, label, kind (gain / deduction / employer charge), in CNSS base?, in IR base?, exemption ceiling parameter, ledger role. Taxability of each allowance is data.
- **Gate:** a pay run cannot be validated if any parameter it used has `verified_at IS NULL` (`rate_unverified`). Same idea as `invoice_mention_rules.verified`.

Parameters to load, with what research found (2026-11-21; **test values only until the accountant ticks them**):

| Code | Value found | Confidence · where to verify |
|---|---|---|
| `cnss.short_term`, `cnss.long_term` | employee 0.52 % + 3.96 % = 4.48 %; employer 1.05 % + 7.93 % = 8.98 %; ceiling 6 000 DH / month | cnss.ma rate table (page old, undated) agrees with several payroll blogs. [Verify: cnss.ma / current decree; a rise of the ceiling to 8 000 was discussed] |
| `cnss.family`, `cnss.tfp` | employer 6.40 % and 1.60 %, no ceiling | blogs + cnss.ma. [Verify: cnss.ma] |
| `amo` | employee 2.26 %; employer 2.26 % + 1.85 % = 4.11 %, no ceiling | cnss.ma FAQ + blogs. [Verify: cnss.ma] |
| `ir.brackets` | 0–40 000: 0 %; 40 001–60 000: 10 %; 60 001–80 000: 20 %; 80 001–100 000: 30 %; 100 001–180 000: 34 %; above: 37 % (LF 2025, unchanged by LF 2026 per one site) | upper brackets from memory, press confirms the first three and 37 %. [Verify: CGI 2026 art. 73, tax.gov.ma] |
| `ir.family_deduction` | 500 DH / dependent / year per LF 2025; one blog says 600 from LF 2026 | conflict. [Verify: CGI 2026 art. 74] |
| `ir.professional_expenses` | 35 % up to a gross of 78 000 / year, else 25 %, capped | from memory, not confirmed by any source read today. [Verify: CGI 2026 art. 59] |
| `smig.hourly`, `smag.daily` | 17.92 DH / hour from 2026-01-01; SMAG 97.44 DH / day from 2026-04-01 (93 before) | press, citing décret n° 2.25.983, BO n° 7469 of 2025-12-29. [Verify: Bulletin Officiel] |
| `seniority.brackets` | 5 % after 2 years, 10 % after 5, 15 % after 12, 20 % after 20, 25 % after 25 | blogs disagree on the last step. [Verify: Code du travail (loi 65-99) art. 350–353] |
| overtime rates, paid-leave accrual, public holidays, payslip mentions | not researched | [Verify: Code du travail art. 201, 231; the decree on the payslip] |
| ANAPEC and other exempt contracts | not researched; not in v1 | [Verify with the accountant] |

### 7.2 Calculation engine [Fable]

- **One implementation, in the database:** `app._payroll_compute(inputs jsonb, params jsonb) RETURNS jsonb`, `IMMUTABLE`, no table access, no clock. Inputs = one employee's month (pay type, base, days, hours, pieces, variable rubrics, dependents, seniority date, advances to recover, year-to-date figures); params = the dated values in force on the period. Output = payslip lines (rubric, base, rate, gain, deduction, employer amount) + totals. The API never sends a computed pay figure to the database.
- Rounding: each line to the centime, half away from zero; totals are sums of rounded lines (house rule). [Verify: rounding of IR and CNSS amounts with the accountant]
- **Tests = golden payslips:** a workbook of hand-computed cases with live formulas (SMIG worker, capped salary, piece worker, mid-month hire, advance, seniority step, bracket edges, dependents), checked by the accountant; the test file reads its expected numbers. Example with the test values above — gross 5 000,00: CNSS 224,00; AMO 113,00; professional expenses 1 750,00; net taxable 2 913,00 (34 956 / year, under 40 000 → IR 0,00); **net 4 663,00**; employer charges 449,00 + 320,00 + 205,50 + 80,00 = **1 054,50**.

### 7.3 Data and flow

| Table | Purpose |
|---|---|
| `employee_contracts` (dated) | contract type, pay type, base salary / day rate / hourly rate / piece rates, start, end. Amount columns not granted; read behind `wages.view`. |
| `employee_pay_facts` (dated) | number of deductible dependents, marital status, bank RIB (encrypted), seniority start. Minimal: no names of family members. |
| `pay_piece_counts` | employee, date, work item, quantity, unit rate, approved by. Proposed from production step events where they exist; approved by the office (design §6.8). |
| `leave_entries` | from, to, kind (paid, unpaid, sick, holiday); a simple paid-leave balance. |
| `salary_advances` | date, amount, paid from (cash register / bank), recovery plan (next payslip or N months). Outstanding = advances − recoveries on validated payslips. |
| `pay_runs` | company, month, status draft → computed → checked → validated → paid, numbered at validation. |
| `pay_run_inputs` | frozen snapshot per employee: days from **validated** attendance, hours, overtime minutes, approved pieces, variables, parameter row ids used. |
| `payslips`, `payslip_lines` | gap-free series `payslip`; immutable after validation; correction = a reversal / regularisation slip in a later run. |

- **The three pay types** share the engine; only the gross base differs: monthly = base salary pro-rated for unpaid absence; daily / hourly = validated days or hours × dated rate (+ overtime at dated rates); piece = approved counts × piece rate, with a floor check against the SMIG for the hours worked [Verify: Code du travail rule for piece workers]. Unvalidated attendance or unapproved pieces → the run refuses to compute for that person and says why.
- **Flow:** RH prepares (`payroll.prepare`) → compute (code) → Checker approves the text and rates (design §0: payroll is a Checker gate) → a second person validates with PIN (`payroll.validate`; the preparer cannot validate their own run unless owner — existing self-approval guard) → payslip PDFs written into Drive `RH / Bulletins` (locked folder) → payment recorded (`payroll.pay`, one `misc_payments` of kind wages per method) → entry 16.
- **Payslip:** PDF by the existing pdfkit path; legal mentions [Verify]. The worker sees **only their own** slip, picture-first: net to receive in big digits, days worked, advance taken back, a speaker button (existing voice clips for amounts). A worker never sees another person's pay; a shop phone never shows payslips.
- **Labour cost feedback:** after validation the system proposes a new `hourly_cost` per employee = (gross + employer charges) ÷ hours; a holder of `wages.edit` confirms. Never automatic (it moves project margins).
- **Declarations (files a person uploads; we never log in to the portals):**
  - CNSS: read the "fichier préétabli" downloaded from Damancom, produce the BDS file to upload (entrants / leavers listed apart), plus the amounts to pay. [Verify: the e-BDS technical specification — record layouts were **not found** in any public source today; get it from the Damancom portal or the CNSS agency]
  - IR: monthly withheld amount with its due date; yearly "état 9421" as XML for SIMPL-IR. [Verify: the DGI EDI "cahier des charges" and XSD for 9421 on tax.gov.ma → Téléservices; only the SIMPL-IS one (2010) was found]
  - Declaration outputs carry the parameter versions used and are stored as Drive files with a checksum.

---

## 8. E-invoicing

**State of knowledge (2026-11-21):** press and firms agree on a "clearance" model (the DGI validates each invoice before it is sent), a structured UBL file and an electronic signature; the DGI's 2025 activity report says the portal has been developed; the calendar and details depend on a decree that sources still described as pending in October 2026. **No official technical specification, API description or calendar was found on tax.gov.ma.** Legal basis cited inconsistently (CGI art. 145-IX in most). Everything below that touches the DGI is [Verify: CGI 2026 art. 145 on tax.gov.ma; the decree in the Bulletin Officiel; the DGI specification when published].

### 8.1 What we build now (phase F1) [Fable]

- **UBL 2.1 generator**, pure function: posted invoice or credit note → UBL XML (Invoice / CreditNote), from the fields 0029 already keeps: `seller_legal`, `buyer_legal`, number and year, dates, `units.ubl_code`, line amounts, `invoice_vat_totals`, `corrects_invoice_id`, payment means from allocations. Core fields follow the generic European semantic model as a neutral base; a small **profile layer** (data + one module) holds everything Moroccan (identifiers ICE / IF, code lists, extra fields) so the DGI profile replaces one file, not the generator.
- **Local validation before posting:** the OASIS UBL 2.1 schema (free) + our own rule list (totals, mandatory identifiers). With e-invoicing on, a failing invoice is refused at posting (`einvoice_invalid`) — the machine-checked field class of design §0 — because a rejected clearance after posting would burn a number and force a credit note.
- **State machine** `einv_documents`: `not_required → pending → signed → submitted → accepted | rejected | retry`, with `einv_attempts` (append-only: time, request checksum, response code, message). Outbox pattern: created in the posting transaction, sent by the API with an idempotency key, exponential back-off, manual "resend" (`einvoice.submit`). Accepted stores the DGI identifier / stamp; the final PDF prints it. Rejected → the owner and Finance see why; the fix is a credit note + new invoice.
- **Interfaces with fakes:** `Signer` (test key only) and `EinvoiceGateway` (mock that accepts, rejects, times out). Tests cover every transition and the retry rules.
- **Flags:** `companies.einvoicing_mode` `off | test | live` (owner + Mosaid admin CLI, same pattern as `invoicing_live` and AI switches); `einvoice_calendar` (dated, global: who must start when, `verified` flag) drives a "your company must start on …" alert. `live` is impossible while the gateway is the mock.

### 8.2 What waits for the DGI (phase F2)

Signature format and who signs (each taxpayer's own certificate vs the platform's), the real gateway (API or file upload), authentication, required fields and code lists, QR / stamp on the PDF, B2C and export rules, archiving duty, the test environment.

**Key custody [Fable], whichever model the DGI picks:** private keys never in the database, the repo, logs or backups in clear. Default: PKCS#12 file per company on the server, wrapped by the server master key (the scheme 0064 uses for file keys), loaded only inside the signing module, every signature logged (who posted, which invoice, key id). If the law allows a remote / qualified signing service or demands an HSM, that is a paid service → Ali's decision with the price in front of him. Certificate expiry is tracked in the company document vault with alerts.

---

## 9. Permissions, audit, data protection

### 9.1 New codes [Fable]

| Code | Lets the holder | Requires |
|---|---|---|
| `ledger.view` | read journals, grand livre, balances, queue | `costs.view`, `vat.view` |
| `ledger.post` | manual entries, classify lines, retry queue (PIN) | `ledger.view` |
| `ledger.close` | lock / reopen / validate months, close the year (PIN) | `ledger.post` |
| `ledger.setup` | chart, journals, account mapping, export profiles | `ledger.view` |
| `ledger.export` | accountant export with pièces | `ledger.view`, `drive.view` |
| `tax.declare` | validate VAT declarations, produce tax files (PIN) | `ledger.view` |
| `bank.view` | statements, lines, reconciliation report | `cash.view` |
| `bank.import` | upload a statement | `bank.view` |
| `bank.reconcile` | confirm / undo matches, create from a line (PIN) | `bank.view`, `payments.view`, `supplier_payments.view` |
| `payroll.view` | every payslip and run | `wages.view` |
| `payroll.prepare` | inputs, pieces approval, leave, compute | `payroll.view`, `employees.edit` |
| `payroll.validate` | validate a run (PIN; not one's own) | `payroll.view` |
| `payroll.pay` | record wage and advance payments (PIN) | `payroll.view`, `cash.view` |
| `payroll.declare` | CNSS and IR files | `payroll.view` |
| `einvoice.view` / `einvoice.submit` | see states / resend | `sales.view` |

None is shop-safe; none is connector-safe (AI assistants over MCP get no ledger, bank or payroll access in v1). Owner-only, not permissions: `accounting_mode`, `einvoicing_mode`, certificates, reopening a locked month's VAT.

The ledger shows wage **totals** (one aggregated payroll entry per run), never a person's pay; individual pay needs `payroll.view`. Audit rows of payroll and bank tables are readable only with that table's own view code in addition to `audit.view`; identifiers (RIB, CIN) are masked in audit rows as 0105 does.

### 9.2 Role templates (starting copies; the CEO edits) [Fable]

| Template | Gets |
|---|---|
| Finance | + `ledger.view`, `ledger.post`, `ledger.export`, `tax.declare`, `bank.*`, `payroll.pay`, `einvoice.*` |
| RH | + `payroll.view`, `payroll.prepare`, `payroll.declare` |
| Admin | all new codes except `ledger.close` and `payroll.validate` (owner ticks them) |
| **Comptable externe** (new, read-only) | `ledger.view`, `ledger.export`, `bank.view`, `vat.view`, `sales.view`, `purchases.view`, `expenses.view`, `payments.view`, `supplier_payments.view`, `drive.view`, `chatter.post` (to ask for a missing paper), and what these require. No write code. Optional ticks: `ledger.post` + `ledger.close` (to pass and validate their own entries), `payroll.view`, `text.check`. Marked `external` on the membership; same device-bound link + PIN login; every export logged. |
| Checker, worker, magasin, rep, driver, shop phones | nothing new |

Existing companies: owners only until the CEO ticks (rule of 0012).

### 9.3 Law 09-08 / CNDP points [Fable; each needs the lawyer's view — [Verify: CNDP, loi 09-08, with the lawyer already approved by Ali]]

| Data | Rule |
|---|---|
| Salaries, payslip lines | Columns not granted to `app_user`; read only through functions behind `payroll.view` / own-slip. Not encrypted in the database (code must compute on them) → protected by RLS, disk encryption on the Nindohost server and encrypted backups before they leave it. |
| Employee RIB, company RIB | Encrypted by the API with the company data key (the 0064 scheme), last 4 digits in clear for display. |
| Payslip PDFs, bank statement files, declaration files, export ZIPs | Drive files (always encrypted) in locked folders; downloads logged. |
| Sent to an AI provider (Claude / Mistral only) | **Allowed, with the switch on:** scanned bank statements (they contain names of people who paid — the lawyer's brief must name this), and "label + amount" of an unclassified line to suggest an account. |
| **Never sent to an AI provider** | payslips, pay runs, salaries, contracts, CIN, CNSS numbers, dependents, employee RIB, declaration files, signing keys, the ledger as a whole. Payroll uses no AI at all. Text-layer PDFs and Excel statements are parsed by code, so most statements never leave the server. |
| Logs | No salary, RIB or statement line in application logs or error messages (codes only). |
| External accountant | A recipient of personal data: listed in the company's CNDP record; access by named login, never a shared password; exports aggregated for payroll. |
| Retention | Accounting records and pièces must be kept 10 years [Verify: loi 9-88 art. 22, CGI art. 211]; Drive's auto-delete must skip accounting, payroll and bank folders. Payroll record retention [Verify: Code du travail]. |
| Workers' rights | Each worker can see (and hear) their own slips; RH can print a copy. |

---

## 10. Build order

"Unit" = one plan the size of Plan 3 (about 14 migrations with tests, database layer). API ops and web screens are counted beside it.

| Phase | Contents | Depends on | Size | Migration range (reserved) |
|---|---|---|---|---|
| **A0 Groundwork** | all new permission codes, role templates, enum values, `bank_accounts`, `payments.bank_account_id`, `gl_settings`, `legal_parameters`; PGlite go / no-go for the trigger + savepoint + advisory-lock pattern | — | 2 migrations (0.15 unit) | 0114–0115 |
| **A Ledger core** | chart, journals, years / periods, entries, account map, queue + triggers, rules 1–14 and 20–21, lettrage, manual entries, lock / validate / hash, reads (journal, grand livre, balance, partner balance), control checks, backfill; API ops (~25) and the Comptabilité stub screens made live | A0 | 1 unit DB + 0.5 API / web | 0116–0131 |
| **B Export + openings** | canonical export, profiles, Excel / FEC-style / Sage profile, pièces ZIP, AN import, Odoo balance import | A | 0.5 unit | 0132–0137 |
| **C VAT + closing** | tax settings, declaration worksheet + entry 19, relevé de déductions, `misc_payments` rules, stock variation (15), closing helpers, year close, bilan / CPC support views | A | 0.75 unit | 0138–0147 |
| **D Bank** | statements, lines, parsers (code), AI extraction path, checks, scoring, confirm flow, create-from-line, reconciliation report; web screens | A0 (tables); A for the ledger link (last task) | 1 unit (half of it API / parsers) | 0148–0157 |
| **E Payroll** | E1 parameters, contracts, rubrics, engine + golden tests; E2 runs, payslips, advances, leave, pieces, PDF, own-slip view; E3 Damancom + IR files, entry 16–18 | A0; A only for E3's posting task | 1.5 units | 0158–0177 |
| **F1 E-invoice base** | UBL generator, validation, state machine, outbox, mock gateway, flags, calendar table | A0 | 0.5 unit (mostly API) | 0178–0181 |
| **F2 E-invoice live** | signature profile, real gateway, PDF stamp, certificate handling | F1 + the DGI specification | 0.5–1 unit, **blocked** | later |

Total about 6 units of database work plus API / web, F2 excluded.

**Order and parallel work:** A0 first, alone, merged to the integration branch. Then four branches at once, each owning its own files: **A** (`db` 0116–0131, `api/src/registry/ledger.ts`, `contract/src/ops/ledger.ts`, `web/src/apps/comptabilite/ledger*`), **D** (`bank.ts` files, `api/src/bank/`, `web/src/apps/comptabilite/bank*`), **E** (`payroll.ts` files, `web/src/apps/employes/paie*`, `api/src/pdf/payslip.ts`), **F1** (`api/src/einvoice/`, `einvoice.ts` files). B and C start when A is merged. Shared files that A0 touches once so later branches need not: `db/src/permissions.ts`, the test lists (`AUDITED_TABLES`, rls-meta allowlist, permission matrix), the registry and contract index files, the web app registry. Migration files run in number order, so a branch that merges late with a lower range is renumbered at merge if anything higher is already applied on a real server (the 0038 / 0042 precedent).

**Gate per phase** — hand-computed numbers in the tests, full suite on PGlite and a real PostgreSQL 16 run with its printed output:

| Phase | Gate |
|---|---|
| A0 | PGlite + PG16: a trigger that fails inside its savepoint leaves the document posted and one queue row in `error`; 20 parallel posters + one month lock on PG16: no deadlock, no entry dated in the locked month. |
| A | A scripted month: invoice 1 000,00 HT + 200,00 VAT → D 3421 1 200,00 / C 7111 1 000,00 / C 4455 200,00; cheque 1 200,00 recorded, cleared, then a second one bounced; credit note; supplier bill 600,00 TTC with 100,00 VAT; expense; cash to bank. Expected trial balance written by hand in the test; all control checks of 3.7 pass; UPDATE / DELETE on a validated entry as `app_owner` → `immutable_row`; an event in a locked month lands on the first open day; cross-company probe returns 0 rows; every new code in the permission matrix. Then a **shadow run on Ali's Odoo practice data** (189 open invoices = 23 665 435,54 DH must equal the customers control account after the AN import). |
| B | The accountant imports one real month into their software: balances equal to the centime, nothing re-keyed, check sheet signed. Same month exported twice → identical checksums. |
| C | One VAT month computed by hand under each regime (same documents, different month for a late-paid invoice); entry 19 balances; relevé de déductions rows = confirmed bills paid in the month; stock variation = CMUP value difference to the centime. |
| D | On Ali's real statements (he provides them, redacted copies kept outside git): every statement balances or is correctly flagged; ≥ 90 % of lines with a counterpart get the right top candidate; 0 wrong automatic matches among "green"; bounced cheque and a 3-cheque remise handled; a statement that does not sum is never matchable. AI path measured on scanned samples with the ladder, cost reported. |
| E | Golden payslips workbook signed by the accountant: every case equal to the centime; a run with one unverified parameter refuses to validate; the preparer cannot validate; worker A cannot read worker B's slip (every-op-every-role test); then the design's own gate: **2 months in parallel with the pilot's current payroll, same results**; one Damancom file and one 9421 file accepted by the real portals (uploaded by a person). |
| F1 | Generated UBL validates against the OASIS schema for 10 invoice shapes (multi-rate, exempt line, credit note); totals in the XML = the invoice to the centime; all state transitions and retries tested against the mock; `live` refused. |

---

## 11. Risks

| # | Risk | What we do |
|---|---|---|
| 1 | **Legal facts are unconfirmed** (e-invoice spec unpublished; pay rates and file layouts from blogs; VAT default regime disputed; FEC columns second-hand) | Dated tables with `verified` ticks that block validation; an accountant engaged before phase A ends; F2 not planned until the DGI publishes. |
| 2 | **Ledger and documents drift apart** (double count on stock, bounced cheques, VAT under encaissement, openings) | One rule per event with a unique key; control checks block the month lock; shadow mode on real data before `live`. |
| 3 | **Size.** "Sage level" is about 6 more plans; the first pilot is not live yet | Phases with their own gates; A0 + A first; nothing here is needed for the workshop pilot to start; `accounting_mode = off` by default. |
| 4 | **Sensitive data leaks** through the ledger, the audit log, exports, the AI or an external login | Aggregated payroll entry, per-table audit rule, no-AI list, encrypted files, external role read-only and logged, security review stop on every payroll / bank / export task. |
| 5 | **The trigger + "brouillard" design is new for this codebase** (hidden coupling; replacing provisional entries could look like editing the books; PGlite may lack a feature) | A0 proves the pattern first; closed list + meta-test; replacement only by one definer function, audited, impossible after validation; fallback = option B (worker) with the same tables. |
| 6 | Accountant refuses the export format | Profiles are data; acceptance test on a real month is the phase B gate, not an afterthought. |
| 7 | Bank PDF layouts differ per bank and change | Parser per bank behind one interface; the sum check catches a broken parser; AI path as fallback. |

## 12. What I recommend we do NOT build (now)

| Not built | Reason |
|---|---|
| Filing itself (SIMPL-TVA / IS / IR, Damancom upload, logging in to any government portal) | Legal liability, credentials of the company, formats that change; the accountant signs anyway. We produce the data and the files. |
| Liasse fiscale as an official form / EDI, IS computation | Needs the accountant's adjustments (non-deductible charges, provisions). We give balance, grand livre, bilan / CPC support views. |
| Fixed-assets register and automatic depreciation | The accountant passes it as OD entries in v1; a real module is a plan of its own. Say so plainly: this is one place where we stay below Sage. |
| Perpetual stock accounting (an entry per movement) | Not how Moroccan SME books are kept; would double the ledger volume and the ways to double count. |
| Multi-currency, multi-company consolidation, budgets, cost centres beyond `project_id` | Already non-goals; no pilot need. |
| Live bank feed, automatic payment initiation | Not available in Morocco (design §5.2). |
| VAT withholding at source, stamp duty, payment-terms (loi 69-21) declaration | Unverified rules; added as dated parameters + one rule each once the accountant confirms they apply to the pilots (question 7). |
| Special pay regimes (ANAPEC, expatriates, agriculture), pension scheme files, loans to staff | Outside the pilots; rubrics are data so most can be added without code. |
| A generic "rule engine" for postings edited by users | Rules as tested code + accounts as data is simpler and auditable. |

## 13. Open questions (only Ali, the accountant or the lawyer can answer)

| # | Question | Who | My default | Blocks |
|---|---|---|---|---|
| 1 | Which accountant / fiduciaire works with us on this (checks the chart, the account mapping, the golden payslips, the first export), and for how many paid hours? | Ali (spend) | Ali's own accountant, a few hours per phase | **Phase A** |
| 2 | Pilot company: VAT regime (encaissement or débit), monthly or quarterly, and does it recover VAT (cost basis HT)? | Accountant | Encaissement, monthly, recovers VAT; stored as a dated setting, changeable | **Phase A** (rules), C |
| 3 | Fiscal year = calendar year? First ledger year and its opening date? | Accountant | Calendar year; start on 1 January of the pilot's start year, with the AN import | **Phase A** |
| 4 | Which software does the fiduciaire use, and can they send one sample import file? Account code length they want (4–5 digits as in the CGNC, or padded to 8)? | Accountant | Excel + FEC-style text first; codes as in the CGNC, padding in the export profile | Phase B |
| 5 | Periodic stock method with a monthly variation entry — accepted? | Accountant | Yes | Phase C |
| 6 | Payroll: who verifies each rate row (source + tick), and which pay schemes do the pilots really have (pension, mutual, work-accident insurance rate, piece work)? | Accountant + Ali | Accountant ticks; only CNSS / AMO / IR / TFP in v1 | Phase E |
| 7 | Do the pilots sell to public bodies or large companies that withhold VAT at source, and are cash sales with stamp duty common? | Ali + accountant | Assume yes for the tender pilot → add in phase C once verified | Phase C scope |
| 8 | CNDP: may scanned bank statements go to Claude / Mistral? Is payroll processing covered by a simple declaration? Is the external accountant login acceptable as designed? E-invoice signing: are we ready to pay for certificates when the DGI rules come out? | Lawyer + Ali | Statements parsed by code only until the lawyer says yes; certificates decided at F2 with the price | Phase D (AI path), E, F2 |

---

## 14. Sources (all read 2026-11-21)

Official:
- CGI 2026 (text not opened today; articles cited must be read there): https://www.tax.gov.ma/wps/wcm/connect/08712531-1e81-4e28-a38b-2bd9edf8e09e/CGI+2026+FR.pdf?MOD=AJPERES
- DGI activity report 2025 (e-invoicing portal developed): https://www.finances.gov.ma/Publication/dgi/2026/rapport-activit%C3%A9-2025-DGI.pdf
- VAT withholding at source from 2024-07-01: https://www.finances.gov.ma/fr/pages/detail-actualite.aspx?fiche=6947
- SIMPL-IS EDI specification (2010, structure reference only): https://www.finances.gov.ma/Publication/dgi/2010/9370_cahierdescharges.pdf
- CNSS: contribution calculation and AMO rate pages (undated): https://www.cnss.ma/fr/content/comment-s%E2%80%99effectue-le-calcul-des-cotisations-cnss · https://www.cnss.ma/fr/content/quel-est-le-taux-de-cotisation-de-lamo-pour-les-salari%C3%A9s

Not official (firms, vendors, press — used only to know what to verify):
- Sage Maroc on the FEC and CNC avis n° 24: https://www.sage.com/fr-ma/blog/tout-savoir-sur-le-fichier-des-ecritures-comptables-fec/
- CMS on LF 2018 and CGI art. 210: https://cms.law/fr/fra/legal-updates/Maroc-Loi-de-finances-2018-Procedures-fiscales
- E-invoicing: https://lematin.ma/economie/facturation-electronique-un-nouveau-cap-pour-les-entreprises-marocaines/369166 · https://fr.hespress.com/486205-facturation-electronique-les-entreprises-marocaines-a-lepreuve-dune-reforme-majeure.html · https://edicomgroup.com/fr/blog/maroc-obligation-facturation-electronique · https://medias24.com/2026/04/16/dgi-facturation-electronique-lancement-en-preparation-les-details-avec-younes-idrissi-kaitouni-1660967/ (page refused the request; known from its title and search summary only)
- VAT regime and periods: https://upsilon-consulting.com/fait-generateur-exigibilite-tva-maroc/ · https://upsilon-consulting.com/obligations-declaratives-tva-maroc/ · https://wafir.ma/fr/guide/declaration-tva-mensuelle-trimestrielle-calendrier-maroc-2026
- Payroll: https://upsilon-consulting.com/cotisations-cnss-maroc-2026/ · https://clicpaie.ma/blogs/bareme-ir-maroc-2026/ · https://wafir.ma/fr/actu/loi-finances-2026-5-changements-ir-maroc · https://www.bladi.net/maroc-salaire-minimum-augmente-nouveaux-montants-2026,118715.html · https://clicpaie.ma/blogs/la-prime-danciennete-au-maroc-calcul-et-fonctionnement/
- Declarations: https://upsilon-consulting.com/guide-damancom-cnss-maroc/ · https://upsilon-consulting.com/declaration-9421/
- Sage 100 import by configurable format (French community forum): https://communityhub.sage.com/fr/sage-100/f/discussion-generale/263261/automatisation-des-ecritures-comptables-via-excel

**Could not research or confirm:** the DGI e-invoice technical specification and calendar (none published that I could find); the Damancom e-BDS record layout; the 9421 XSD; the text of CNC avis n° 24; the CGNC account list from an official text (codes in section 4 are from memory); which software Moroccan fiduciaires actually use; IR professional-expense rates, upper IR brackets, overtime and leave rules. Ali's `Plan-comptable-Maroc-Excel.xlsx` was opened for its layout only (4 columns, about 1 240 rows); nothing was copied from it.

# Ledger extensions — accountant export, bank statements, payroll, e-invoice file

*2026-11-21. Design only, no code. Written from `main` at 1f23e52f (migrations end at `0224_produced_items`), in the worktree `accounting-ext`. Replaces the blocked draft `2026-11-21-accounting-architecture.md`. It extends the ledger plan `docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md`; it does not redesign the ledger.*

## For Ali - 5 lines

1. **Four add-ons to the accountant's book, nothing rebuilt.** A monthly file pack for the accountant, bank statement import with matching, payroll (weekly, every two weeks or monthly), and a first safe step for the DGI e-invoice. The ledger itself stays exactly as its own plan says.
2. **About 96 working days in total, in pieces you can order one by one.** Foundations 6, accountant export 11, bank 24, payroll 50, e-invoice file 5. Export waits for the ledger to be merged; bank import and the e-invoice file do not. Payroll starts only when you name a pilot that needs it (your decision of 2026-11-20).
3. **Pay stays private.** A person's pay cannot be read through the bank lines, the cash book, the history log, the export or the outside accountant's login. Three limits I cannot remove are written down: whoever holds the bank's paper sees what the bank printed, whoever hands over cash knows the amount, and in a one-employee company the wage total is that person's pay.
4. **No legal figure is trusted from memory.** Rates, ceilings and file formats are dated rows that the accountant ticks; a pay run cannot be validated on an unticked rate. I could confirm the labour-code rules, the data-protection articles and the DGI's VAT-withholding notice on official pages. I could NOT confirm CNSS and IR rates, the minimum wage decree, the Damancom and DGI file layouts, or any e-invoice decree.
5. **No new service, no monthly cost.** Three small free code libraries at most. Nothing is sent to an AI provider: payroll never, bank statements not until the lawyer's written opinion and the CNDP step are on record.

---

## 0. Read this first: three facts that differ from the brief

| Fact (checked today) | Evidence | What this document does |
|---|---|---|
| **The ledger is already being built**, and its plan moved on. `main` holds plan revision 3. The build branch `night-shift/2026-11-20-ledger` holds revision 5 + "Revision 6 (as built)": migrations `0230`–`0243` exist there, about 67 days instead of 57, and several rules changed after the accountant's answers (stock booked once a month by default; cheques we write wait on `51419`; opening account `8900`; VAT withheld at source recorded as its own dated fact in `ledger_vat_withholdings`, not at the invoice date; advances moved to 4421 at month lock). | `git show night-shift/2026-11-20-ledger:docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md` (957 lines; main's copy 842) | Revision 3 on main stays the named authority. Every hook below uses only names that are **the same in both** (`_ledger_post`, `ledger_entries`, `ledger_lines`, `ledger_source_events`, `ledger_account_rules`, `ledger_settings.live`, `ledger_checks`, `_ledger_holding_account`, `period_locked`, permissions D8). Where the two differ I say so. Edit E0 in section 4 asks the lead to settle it. |
| **`0225` is not free.** `claude/voice-chat-gemini` has `0225_voice_chat.sql`. | branch scan, table in 3.2 | Not used. |
| **The held ledger block is not clean.** The Gemini fix branches (`origin/gemini/fix-*`, collected in `claude/gemini-round1-finish`) carry 17 migrations numbered `0230`–`0250`, the same numbers as the ledger's `0230`–`0243`. | branch scan | Not mine to fix; it is Risk 2 and Question 2. This document reserves `0260`–`0299` and leaves `0251`–`0259` free for that renumbering. |

---

## 1. What main has today for the four features (verified)

| Feature | Exists on main | Missing |
|---|---|---|
| **Accountant export** | `app.vat_summary` / `vat_settled_summary` (0034, 0036) and the screen `rapport-taxes`; aging and partner balance screens; `app.attendance_export_csv` (0080) is the only CSV made by the database. `db/gaps/comptabilite.md` lists the ledger screens as stubs. The API has `pdfkit` and `read-excel-file` 9.3.14 (a reader); no ZIP, no XML, no spreadsheet writer (`api/package.json`). | Any journal file. The ledger plan adds on-screen reports with a CSV button (Task 15) and, as built, a CSV of the relevé des déductions. No importable journal file, no pièces, no log of what was sent, no login for an outside accountant. |
| **Bank** | `bank_balance_entries` (0032): a typed balance, not posted. `bank_deposits` / `bank_deposit_lines` (0167): deposit slips `REM-YYYY-NNNN` of cheques and LCN, `bank_name` / `bank_account` as free text, read with `payments.view`. `payments` (0033): append-only except `status` and `status_changed_on`; its `bank_name` is the drawer's bank. `payment_status_history` (0035) and `app.set_payment_status` (0035, 0055). `company_legal_details.bank_name` / `bank_account` (0106, one RIB, free text). The Excel / CSV import reader with its file limits (0195). | A bank-account table, statements, lines, matching, reconciliation. Gaps file rows C-26, C-36, C-38 = stub. |
| **Payroll** | `employees` (0007): `hourly_cost_centimes`, `user_id` optional. 0080 adds `worker_kind` (permanent / journalier / tacheron), `pay_basis` (mois / jour / heure / tache), `day_rate_centimes`, `id_number` (CIN), `cnss_number`, `cnss_state`, `hired_on`, `left_on`. Rates sit behind `wages.view` (views `employee_costs` 0013, `employee_day_rates` 0080). `attendance_sheets` / `attendance_days` (0080): present / demi / absent, minutes, overtime, project, validated by the office; `app.attendance_month`, `app.workers_without_cnss`. Timesheets (0066). A masked audit trigger exists (0105, `worker_proposal_ids`). The company's own CNSS number (0106). | Rate tables, contracts, pay runs, payslips, advances, wage payments, declarations. `cash_movements.kind` (0032) has no kind for wages. No table holds a legal rate. |
| **E-invoice** | The invoice keeps what a UBL file needs: frozen `seller_legal` / `buyer_legal` (0029), number and year, `units.ubl_code` (0028), view `invoice_vat_totals` (0029), `corrects_invoice_id`, the four legal ids with one rule each (0197), VAT rates seeded per company (0217), décompte holdbacks (0133). `invoice_mention_rules` (0029) is the house pattern for a legal list: global, every row `verified = false`. | Any XML. No generator, no schema check. |

Also relevant, and unchanged by this document: `audit_log` has one read rule, `audit.view` reads every row of every table (0013:88); the audit trigger copies the whole row (0010). `db/src/permissions.ts` holds 76 codes (80 with the ledger); `ADMIN_EXCLUDED` = every code that reaches `costs.view` or `stock_value.view`; the finance template already holds `wages.view` and `employees.view` (through `costs.view`).

---

## 2. Design, feature by feature

Rules that hold for all four (from the ledger plan and the project, not repeated below): integer centimes MAD; no INSERT / UPDATE / DELETE grant to `app_user`; writes are `SECURITY DEFINER` functions with `search_path = app, public, pg_temp`; every table has `company_id`, composite FKs and RLS (company term AND permission term); `_once` wrappers with a client event; posted rows are immutable, a fix is a reversal; no account number inside a function body; a failed ledger posting rolls the business event back; errors are codes, added to `contract/src/errors.ts`, `api/src/errors.ts` and the French labels in the task that first raises them.

### 2.0 Foundations (phase X0) — three small things the others need

**(a) `legal_parameters` — the one home of legal figures.** Global table, no company column, read-only for the app, written only by an admin CLI (`npm run set-legal-parameter`, like `set-plan`). Columns: `code`, `valid_from`, `valid_to`, `value jsonb`, `source_url`, `source_date`, `verified_by`, `verified_at`, `verified_doc` (the accountant's signed sheet in Drive). A new figure is a new row, never an update. **The migration ships no value.** Tests insert their own rows, marked as test values. Production rows are loaded from a reviewed file and stay `verified_at IS NULL` until the accountant signs. Code that needs a figure reads the row in force on the date; a missing row raises `parameter_missing`, an unticked row raises `rate_unverified` at the step named in each feature.

**(b) Audit log read rule (review M4).** Today `audit.view` reads everything. New global table `audit_read_rules(table_name, permission_code)` and the policy becomes: company AND `audit.view` AND (no rule for the row's table OR the reader holds the rule's code). Payroll and bank tables are listed with `payroll.view` / `bank.view`. Payroll tables also use a **masking audit trigger** (the 0105 pattern): the log keeps who, when and which row; amounts, RIB and CIN are written as `[masqué]`. Meta-test: a table that has a column in `SENSITIVE_COLUMNS` and an audit trigger must have a rule.

**(c) `bank_accounts`.** The company's accounts: `label`, `bank_name`, `rib_enc` (encrypted by the API with the company key of 0064; last 4 digits in clear), `is_default`, `active`. No ledger column: the link to a 5141 sub-account is made later (2.2, step B2) through a ledger rule. Managed with the existing `cash.manage`.

None of the three touches a ledger object, so X0 can be built before the ledger is merged.

### 2.1 Accountant export (phase A)

**What the ledger plan already gives:** balance générale, grand livre, journals (the livre-journal listing in legal-number order), livre des tiers, bilan and CPC working views (D7, Task 12), a CSV button on those screens (Task 15), the VAT sheet and the relevé des déductions (Task 13; CSV as built). **Added here, and only this:** one journal file a fiduciaire can import, the pièces, a record of what was sent, and a safe login for an outside accountant.

| Part | Design |
|---|---|
| Dataset | One function `app.export_journal(p_from date, p_to date)`, `STABLE`, reads `ledger_entries` + `ledger_lines` + `ledger_accounts` + `ledger_journals` only. One row per line: journal code and name, legal number (or `seq` when the month is not locked), entry date, document date, account code and name, partner code and name, pièce reference (the source document's printed number), label, debit, credit, lock date (from `ledger_period_events`), currency MAD. Every format is a rendering of this dataset; no format has its own query. |
| Final or draft | A month is **final** only when it is locked (ledger D5: locking gives the legal numbers). An unlocked month can be exported, but every file name and header says `BROUILLARD`, lines carry no legal number, and no batch is recorded as sent. This answers review M2 without touching the ledger. |
| Batches | `export_batches` (append-only): company, period, profile, who, when, sha256 of each file, first and last legal number per journal. A locked month exported twice gives the same bytes (fixed sort: journal, number, `seq`, `line_no`; fixed line ends). If the owner later unlocks that month (ledger D5 allows the newest month), the batch shows in red "month reopened after export" until it is exported again. |
| Profiles | `export_profiles` (data, per company, copied from global templates): column list and order, separator, encoding, date format, decimal sign, account length, journal-code map, partner-code rule. Rendered by the API in TypeScript, streamed. Shipped: `csv_generic` (the dataset as is) and one starter profile to adjust with the pilot's fiduciaire. **[Verify — fiduciaire]** which software they use and one sample import file; **[Verify — accountant]** the columns of the "fichier des écritures comptables" (CNC avis n° 24, not opened). A new software = a new profile row, no code. No Excel workbook in v1: it would need a spreadsheet writer (`exceljs` 4.4.0 pulls 9 dependencies); CSV with `;` opens in Excel. |
| Pièces | A ZIP built by the API: one file per source document of the period (invoice PDF from the existing `pdfkit` path, supplier bill scan, expense photo, instrument photo) plus `index.csv` (pièce reference → file). Each file is fetched through its own record's See rule, not by browsing Drive. **Left out always:** payroll papers and bank statement files (review H6d). |
| Outside accountant | New template role `comptable_externe` holding one code, `ledger.external_read`, which opens **only the export desk**: list of months with their lock state, the pack (journal file, balance, grand livre, livre des tiers, relevé CSV, pièces ZIP), the batch log. No interactive ledger screens, no Drive, no employee list. The ledger carries no employee identity (lines are tagged with customer, supplier, project, cash box only), so the pack contains no name, CIN, CNSS number or wage rate. He sends his own entries back on paper or by file; a Finance user types them (`ledger.post_manual`). If Ali wants him inside the ledger screens, he gets the Finance role knowingly (Question 11). |

**Ledger-plan hooks.** Reads the tables named above; calls no ledger function; adds no posting rule, no rule key, no journal. The export functions are new definer functions in this phase's own migration, guarded by `ledger.export` OR `ledger.external_read`, so no ledger report function is restated. Needs the ledger merged through its Block F.

**Library.** ZIP writer, compared on the npm registry today: `yazl` 3.3.1 (MIT, 1 small dependency, no install script, streaming), `fflate` 0.8.3 (MIT, no dependency, no install script), `archiver` (the heavy one `exceljs` pulls). **Pick `yazl`** for streaming large packs; confirm its streaming API in its README before installing. Free; allowed by DECISIONS 2026-11-17 ("free npm packages needed by the build").

**Tests.** The Task 4 invoice fixture exports 5 lines, debit = credit = 1 750,00; locked month → same sha256 twice; unlocked month → `BROUILLARD`, no batch; unlock after export → batch flagged; `comptable_externe` gets 403 on every `ledger.*`, `employees.*`, `payroll.*`, `drive_documents.*` op and receives a pack with no payroll file; B's accountant cannot read A's batch.

### 2.2 Bank statement import and matching (phase B)

Two steps. **B1 works without the ledger** (it acts on payments, as the office does by hand today). **B2 ties bank accounts to the ledger** and needs the ledger merged.

**B1 flow**

| Step | Design |
|---|---|
| 1. Upload (`bank.import`) | CSV or Excel through the existing 0195 reader (same limits and error codes), or a PDF **with a text layer** parsed by code, one parser per bank layout. The file is stored encrypted in a locked Drive folder `Finance / Relevés`. **No AI in v1.** A scanned or photographed statement is typed into the same grid by a person. Nothing leaves the server. |
| 2. Machine checks (blocking) | opening + sum of lines = closing; printed running balance per line when present; dates inside the period; opening = previous statement's closing for that account; duplicate lines against earlier statements (hash of date, amount, label). A failed check leaves the statement `needs_check` with the gap in DH. No matching before it balances. |
| 3. Proposals (code, deterministic) | For each line, candidates among: customer and supplier payments not yet matched, **done deposit slips** (`bank_deposits.total_centimes`, review M7), cash-to-bank moves, bank-paid expenses, and later wage payments. Exact amount to the centime is required for any automatic proposal; then instrument number found in the label, date window, partner name tokens. Windows are company settings. One line may cover several items (a slip) and one item several lines; the match row carries the amount. |
| 4. Confirm (`bank.reconcile`, PIN) | Bank line beside what was found, green or orange. Confirming a cheque or LCN line calls the existing `app.set_payment_status(…, 'cleared', bank date)`; a slip line clears each payment of the slip; a bounce calls the same function with `bounced`. Confirming never edits an amount. In chunks of 50 per request (API limit 15 s). |
| 5. Unmatched line | "Create from the line" opens the existing dialogs, pre-filled, and a person confirms through the normal op: customer payment, supplier payment, bank-paid expense (fees: the category mapped to 6147), cash ↔ bank move. **LCN discount, agios, loan instalments, CNSS and tax debits are not booked by this screen**: the line is flagged "pour le comptable"; he posts a manual `BQ` entry (ledger Task 11 allows journal `BQ`) and links it to the line (review M8). No `misc_payments` table. |
| 6. State | Tables `bank_statements` (account, period, opening, closing, file, parser, check result, status `proposed → needs_check → balanced → reconciled`), `bank_statement_lines` (dates, label, signed amount, extracted reference, hash, status), `bank_matches` (line, target type and id, amount, signals, confirmed by / at, undone by / at). Immutable once `balanced`; a wrong statement is voided whole and re-imported; a match is undone by its own audited op. **No column is added to `ledger_lines`** (review M3): the link is `bank_matches` → source document → ledger source key. |

**B2: several bank accounts, without touching `payments` (review H8)**

- New append-only table `treasury_bank_links(source_type, source_id, bank_account_id, origin, replaces_id)`; `source_type` ∈ payment, expense, cash_movement, bank_deposit, staff_payment; `origin` ∈ `default`, `user`, `bank_match`.
- Each bank account gets a company sub-account under 5141 (the ledger lets a company add `514101`, Task 2) and one rule: key `bank` narrowed by a new scope type `bank_account` (edit E3).
- The plain 5141 account stays the default of key `bank` and now means **"bank, account not yet known"**.
- At posting, the ledger's `_ledger_holding_account` (0235) asks: is there a link for this source? → that account's sub-account; else 5141. When a company has exactly one active bank account, a trigger named `bank_account_default` on `payment_status_history` (fires before `ledger_post` by name order, the technique the plan already uses) writes the `default` link first, so a one-bank company never sees the unassigned account.
- Assigning or correcting later (by a person, or by confirming a bank match) inserts a link and posts a **reclass entry** through `_ledger_post`: Dr new bank sub-account / Cr the account the money sat on, source `(treasury_bank_link, id, assign)`, journal `BQ`, dated the bank date, late rule `refuse`.
- Reconciliation report per account and date: balance in the books (its 5141 sub-account) ± lines not matched = statement closing. As built, cheques we wrote wait on `51419` until the bank debits them, so the match is what moves them; under revision 3 the bank was credited when the cheque was written and the match posts nothing. Both work.
- New check rows: `bank_unassigned` (balance of plain 5141 = money events without a link), `bank:<account>` (books vs last reconciled statement, information), and a close-checklist row "bank lines not matched in this month" (edit E5).

**Locked months.** A bank date inside a locked month makes `set_payment_status` answer `period_locked` (ledger D5: own money events are refused, never moved). So the month is reconciled **before** it is locked; the checklist row above says so.

**Permissions.** `bank.view`, `bank.import`, `bank.reconcile` (table in 2.5).

**Privacy (review H6a, H6d).** `bank_statement_lines.label` is not granted to `app_user`; lines are read through `app.bank_lines(...)`. A line is shown with its label masked ("Virement — masqué"), for any reader without `payroll.view`, when it is matched to a wage payment, or was marked personal by a person, or — checked by code at import, before anyone reads — its label contains the name tokens or the RIB of an employee. The statement **file** can be opened only by the owner, by a holder of `bank.import` + `payroll.view`, and by the person who uploaded it. Not a leak, and said plainly: the uploader already holds the bank's paper; Mosaid cannot hide what the bank printed, it only makes sure nobody else gains that view. Residual: a wage transfer whose label names nobody we know stays readable to `bank.view` until someone marks it.

**Tests.** Statement opening 120 000,00; lines +60 000,00 (slip REM of two cheques 25 000,00 + 35 000,00), −40 000,00 (our cheque n° 4471), −150,00 (fees), +50 000,00 (customer transfer), −12 500,00 (unknown); closing 177 350,00 → `balanced`. Closing typed 177 530,00 → `needs_check`, gap 180,00, no proposal. Confirm: two customer cheques `cleared` on the bank date, our cheque `cleared`, fees become a bank-paid expense of 150,00, the transfer links to its payment with no status change, the last line stays unmatched. With B2: books 189 850,00 − 12 500,00 unmatched = 177 350,00. A payment recorded before any bank account existed sits on 5141; assigning it posts Dr 514101 / Cr 5141 for its amount and `bank_unassigned` returns to 0. Finance without `payroll.view` reads the wage-matched line masked through every read op; `bank.view` without `payments.view` cannot be granted (closure test); second import of the same file → duplicates refused.

### 2.3 Payroll (phase C)

**Not started until a pilot needs it** (DECISIONS 2026-11-20). Designed now because the ledger plan leaves wages out of the books (its risk 8) and the construction pilot pays journaliers weekly.

**What the law says, read today on the Ministry of Justice's consolidated Code du travail (version of 26 October 2011; later changes not checked):** wages are paid at least twice a month, at most 16 days apart, to ouvriers, and at least monthly to employés (art. 363); for piece or task work lasting more than a fortnight the worker receives acomptes each fortnight (art. 364); a payslip is handed over at each payment, its mentions fixed by the labour authority (art. 370); a pay book is kept and may be replaced by a computer system the labour inspector accepts (art. 371–372); seniority bonus 5 / 10 / 15 / 20 / 25 % after 2 / 5 / 12 / 20 / 25 years (art. 350); overtime +25 % by day and +50 % by night, +50 % and +100 % on the weekly rest day (art. 201); a loan is recovered by at most one tenth of each wage due, and an acompte is not a loan (art. 386); the minimum wage is set by regulation, per hour outside agriculture and per day in agriculture (art. 356–358). **These still go in `legal_parameters` as rows to tick, not in code.**

**Everything else is [Verify — accountant, from the official text]:** CNSS, AMO and training-tax rates and the ceiling; IR scale, professional-expense allowance, family deductions; SMIG and SMAG amounts and dates; work-accident insurance; the payslip mentions; rounding. Values found on the web are used **only as test values** in the examples below.

**Data**

| Table | Holds |
|---|---|
| `company_pay_settings` | `live`, **pay period for hourly / daily / task workers: `week`, `quinzaine` or `month`**, period for monthly staff (`month`), week start day, minimum-wage code (`smig` / `smag`), work-accident rate (dated), default cash box. |
| `pay_rubrics` | Per company, from a template: code, label, kind (gain / deduction / employer charge), in the CNSS base?, in the IR base?, ledger rule key. Taxability is data. |
| `employee_contracts` (dated) | Pay basis and amount: monthly salary, day rate, hourly rate, task rates. Amounts not granted; read behind `wages.view`. The 0007 / 0080 rate columns stay as they are (project costing uses them). |
| `employee_pay_facts` (dated) | Dependants count, seniority start, RIB (encrypted). No family names. |
| `pay_task_entries` | For tâcherons: date, project, work done, quantity, unit rate or lump sum, approved by. |
| `staff_advances` | One advance: employee, date, amount, paid from (cash box / bank account), recovery plan. Outstanding = advances − recoveries on validated slips. |
| `pay_runs` | One run = one period for one group: status `draft → computed → checked → validated → paid`, period from / to, numbered at validation. |
| `pay_run_inputs` | Frozen per employee: days and half-days from **validated** attendance (0080), hours, overtime minutes, approved tasks, month-to-date figures, and the ids of the `legal_parameters` rows used. |
| `payslips`, `payslip_lines` | Gap-free series `payslip` (existing `document_counters`), immutable after validation. A mistake = a reversal slip in a later run. |
| `staff_payments`, `staff_payment_batches` | Payment of nets and of advances. One batch per run and per method; the per-person rows are behind `payroll.view`. |

**The engine.** One pure function `app._payroll_compute(inputs jsonb, params jsonb) returns jsonb`, `IMMUTABLE`, no table access, no clock. The API never sends a pay figure. No AI anywhere in payroll.

**Weekly and fortnightly pay, exact at month end (review H9).** The CNSS ceiling and the IR scale are monthly, so a weekly slip cannot be computed alone. Rule: **month-to-date**. For each run, deduction = (deduction due on the gross earned since the 1st of the month, rounded to the centime) − (deductions already withheld by earlier runs of that month). A period that straddles two months is split by work date. Every slip is a real payslip with real deductions, the month's total is exact with no catch-up slip, and a monthly run is the same engine with one period. **[Verify — accountant]** that he accepts this method rather than "acomptes each week + one monthly slip"; and whether IR must also be evened out over the year (Question 7).

**Workers without a login.** Most journaliers and tâcherons have no `user_id`. Everything is done by the office. The slip is a PDF (existing `pdfkit` path) that RH prints or shares; a printed "état de paie" per batch is signed by each worker and its photo is attached to the batch (locked folder `RH / Paie`). A worker with a login sees only his own slips (`payslips.mine`: member + own employee row; shop phones never). A worker still only "proposed" in the roll call (0080 `worker_proposals`) blocks the run for that person until RH accepts him. A worker without a CNSS number is paid and listed "à immatriculer".

**Flow.** RH prepares (`payroll.prepare`) → compute → the Checker approves text and rates (design §0) → a second person validates with PIN (`payroll.validate`; not the preparer, unless owner). **Validation is refused with `rate_unverified` while any parameter row used is unticked.** → slips numbered → payment (`payroll.pay`).

**Declarations (data only; nobody logs in to a portal for the company).** CNSS: the month's figures per worker (days, gross, capped base, contributions), entrants and leavers apart. IR: monthly withheld total; yearly statement data. **The file layouts were not found** (Damancom e-BDS and "fichier préétabli"; the DGI's 9421 schema): the layouts become `legal_parameters` rows once someone with a portal login downloads the official notice (Question 9). Until then C4 produces a checked table, not an upload file. Gate changed as the review asked: the file must match the accountant's own file for the same real month; he uploads it as the real declaration only after that.

**Ledger-plan hooks**

| Event | Trigger (ledger D2 shape: pure `_ledger_lines_x` + thin `_ledger_from_x`) | Entry (rule keys; default accounts **[Verify — accountant]**, in the seed only) |
|---|---|---|
| Run validated (`pay_runs` → `validated`) | `ledger_post` on `pay_runs`, source `(pay_run, id, validate)`, journal `OD`, date = period end, late `refuse` | Dr `wages_gross` (6171) per project of the validated days; Cr `social_payable` (4441) employee CNSS + AMO; Cr `wage_tax_payable` (4452…) IR; Cr `staff_advances` (3431) advances taken back; Cr `wages_payable` (4432) net. Second pair: Dr `social_charges` (6174) / Cr `social_payable` for the employer part. **Lines are sums per account and project; no line names a person.** |
| Advance paid, net paid (`staff_payments` INSERT) | `ledger_post` on `staff_payments`, source `(staff_payment, id, pay)`, journal `CS` or `BQ`, date = payment day, late `refuse` | Advance: Dr `staff_advances` / Cr cash (the cash-box rule) or bank. Net: Dr `wages_payable` / Cr cash or bank. |
| Cash side | The payment writes one `cash_movements` row per **batch** through `app._post_cash`, new kind `staff_out` (the CHECK of 0032 gains one value; `_post_cash` and the day-book labels to be checked on main before coding). The ledger's cash trigger does not post it (it posts only `opening`, `to_bank`, `from_bank`, `count_adjustment`); the payroll builder tags the cash box, so the ledger's `cash:<box>` check still equals the cash book. | |
| CNSS and IR paid to the bodies | Not built: a bank line flagged "pour le comptable" → manual `BQ` entry Dr 4441 / Cr bank (2.2 step 5). | |
| Checks | `_ledger_checks_payroll`, added to the union file: `wages_payable` and `staff_advances` (lines of payroll-made entries only, the plan's N6 technique) = payroll tables; `events_posted` learns the two new source tables (edit E4). The close checklist row "wages posted" becomes a real figure when payroll is live. | |

A company with payroll off keeps posting wages by a manual entry, as the ledger plan says. Switching payroll on mid-year is refused unless the month is open and the accountant confirms no manual wage entry exists for it (a warning list, not a guess).

**Permissions and privacy (review H6b, H6c, H7, M13).** Codes in 2.5. A person's pay is readable only with `payroll.view`, with two narrow, named exceptions: (1) `payroll.pay` shows, for a validated batch not yet paid, **name and net to hand over** — no gross, no deduction, no dependants, and the list empties once paid; whoever hands over cash must know the amount. (2) The worker himself. Side paths closed: the cash book shows one row per batch ("Paie — lot n°", no name) and an advance as "Avance au personnel" with no name; ledger lines are sums; the audit log is masked and behind its rule (2.0 b); the export leaves payroll papers out; the outside accountant sees ledger totals only. **Limits said plainly:** an advance is one person's amount without his name; a run or a company with one or two people makes the total that person's pay to anyone holding `ledger.view` (amounts cannot be masked in a ledger that must balance) — Question 14.

**Tests = golden payslips**, a workbook with live formulas checked by the accountant; the test file reads its expected numbers. Hand-computed with **test values** (CNSS 4,48 % capped at 6 000,00; AMO 2,26 %; employer 8,98 % capped, 6,40 %, 1,60 %, 4,11 %):

| Case | Expected |
|---|---|
| Journalier at 150,00 a day, weekly runs of 6, 6, 5, 6 days | Gross 900,00 / 900,00 / 750,00 / 900,00. CNSS 40,32 / 40,32 / 33,60 / 40,32 = 154,56 = 4,48 % of 3 450,00. AMO 20,34 / 20,34 / 16,95 / 20,34 = 77,97. Net 839,34 / 839,34 / 699,45 / 839,34 = **3 217,47**. |
| Same worker, advance of 300,00 in week 2 | Paid in week 2: 539,34. Entry: Dr 6171 900,00; Cr 4441 60,66; Cr 3431 300,00; Cr 4432 539,34. Employer: Dr 6174 189,81 / Cr 4441 189,81. After payment 3431 = 0, 4432 = 0, 4441 = 250,47 credit. |
| Monthly 8 000,00 paid as two fortnights of 4 000,00 | CNSS 179,20 then 89,60 (base capped at 6 000,00 for the month → 268,80). AMO 90,40 + 90,40. |
| Monthly 5 000,00 (the review's check) | CNSS 224,00; AMO 113,00; net **4 663,00** with the test IR values; employer 1 054,50. |
| Refusals | unticked rate → `rate_unverified`; unvalidated attendance → that person is skipped with the reason; pay day in a locked month → `period_locked`; preparer validates his own run → refused. |
| Leak probes | Finance without `payroll.view`: no individual pay through `cash.*`, `bank.*`, `ledger.*`, `audit.*`, the export pack. `comptable_externe`: no name, CIN, CNSS number, rate. `payroll.pay` alone: net and name of unpaid batches only. |

### 2.4 E-invoice file (phase D) — the minimum safe step

**State today.** The DGI's 2025 activity report (finances.gov.ma, read today) says it has developed an e-invoicing portal for issuing, sending and receiving invoices and for declaring later events (payments, receipts, disputes). **I found no decree, no calendar and no technical specification on an official page**; press in 2026 still reports the decree as under review. DECISIONS 2026-11-20 says: wait for the DGI.

| Built now (F1) | Not built until the DGI publishes (F2) |
|---|---|
| A pure TypeScript function in `api/src/einvoice/`: posted invoice or credit note → UBL 2.1 XML (Invoice / CreditNote), from stored fields only: `seller_legal`, `buyer_legal`, number, dates, due date, `units.ubl_code`, line amounts, `invoice_vat_totals`, `corrects_invoice_id`. It **copies** stored amounts; it computes nothing. Everything Moroccan (which identifier goes where, code lists) sits in one small profile file, so the DGI profile replaces one file. | Any state machine, outbox, signer, gateway, key custody, posting gate, QR or stamp on the PDF, company switch, permission code, migration, screen or op. |
| Validation in tests against the OASIS UBL 2.1 schemas (OASIS Standard of 4 November 2013; schemas to be downloaded from docs.oasis-open.org and their notice kept beside them). | "Payment means from allocations" is dropped for good: allocations come after posting (review L5). Only the due date and stated terms are written. |
| Tests only. No user can produce or download the file. | Holdbacks of a décompte invoice and VAT withheld at source: not mapped; they wait for the DGI's field list. |

Why nothing more: a state machine built on a guess is thrown away when the spec lands, and a "preview" file in customers' hands would look official. The generator is 5 days and tells us early which stored fields are missing.

**Ledger-plan hooks:** none. No migration (range `0292`–`0295` is only held for F2).

**Library.** Schema check, test-time only: `xmllint-wasm` 5.3.0 (MIT, Node ≥ 16, no dependency, no install script — npm registry, read today) vs `libxmljs2` (native build, heavy on Windows) vs `xsd-schema-validator` (needs Java). **Pick `xmllint-wasm`** as a dev dependency of `api`. The XML is written by hand (escaping function + tests); no XML library at run time.

**Tests.** The ledger Task 4 invoice: lines 1 000,00 at 20 % and 500,00 at 10 % → tax-exclusive 1 500,00; two tax subtotals 200,00 and 50,00, tax total 250,00; payable 1 750,00; valid against the Invoice schema. Its half credit note: 500,00 / 100,00 / 600,00, references the invoice number, valid against the CreditNote schema. A customer name with `&`, `<` and Arabic letters survives. A draft invoice → refused. The XML totals equal the stored `ht / vat / ttc_centimes` to the centime.

### 2.5 Permissions (10 new codes: 80 after the ledger → 90)

| Code | Lets the holder | requires | Templates besides owner |
|---|---|---|---|
| `ledger.export` | build and download the pack, manage profiles | `ledger.view` | finance |
| `ledger.external_read` | the export desk only (2.1) | — | `comptable_externe` (new template) |
| `bank.view` | statements, lines (masked as in 2.2), reconciliation | `cash.view`, `payments.view`, `supplier_payments.view` | finance, admin |
| `bank.import` | upload a statement | `bank.view` | finance, admin |
| `bank.reconcile` | confirm / undo matches, create from a line (PIN) | `bank.view`, `payments.record`, `supplier_payments.record` | finance, admin |
| `payroll.view` | every run and payslip | `wages.view` | rh |
| `payroll.prepare` | inputs, tasks, advances, compute | `payroll.view`, `employees.edit` | rh |
| `payroll.validate` | validate a run (PIN, not one's own) | `payroll.view` | — |
| `payroll.pay` | pay a validated batch: name + net only (PIN) | `cash.view` | — |
| `payroll.declare` | CNSS and IR data | `payroll.view` | rh |

- None is shop-safe or connector-safe.
- **Admin template (review M5).** `ADMIN_EXCLUDED` is computed from roots. The roots become `costs.view`, `stock_value.view`, **`ledger.external_read`** (it has no `requires` on purpose, yet shows profit and stock value in the pack) and **`payroll.view`** (default: the admin does not read payslips; Question 10). So admin gets `bank.*` and `payroll.pay` only; no `ledger.*`, no payslip.
- **Finance (review H7).** Finance does not get `payroll.view`. If the CEO ticks `payroll.pay` on Finance, Finance sees name + net of unpaid batches and nothing else.
- **Why `ledger.external_read` may skip the closure (review H5).** `ledger.view` requires `costs.view` → `wages.view` → `employees.view` (names, CIN, CNSS numbers, rates). An outside party must not get that. The new code guards only export functions over ledger tables, which hold no employee identity. Test: with this code alone, every op outside `export.*` answers 403.
- Existing companies: owners only until the CEO ticks (rule of 0012). Every list stays closed under `requires` (`permissions.test.ts`); matrix probe per code.

### 2.6 Law 09-08 / CNDP

Read today on the CNDP's copy of the law: a transfer to a foreign State needs that State to give sufficient protection, the CNDP keeping the list (art. 43); otherwise the person's express consent, or one of the listed cases, or the CNDP's express authorisation (art. 44). Prior **authorisation** is needed, among others, for processing data that include the national identity card number (art. 12-1-e); other processing needs a prior declaration (art. 12-2). Mosaid already stores CIN numbers (0080).

| Point | Rule in this design |
|---|---|
| Payroll | No AI, ever. No payroll document type exists in `ai_doc_switches` and a CHECK refuses one. |
| Bank statements | No AI in v1 (2.2 step 1). If it is ever added: a table `legal_clearances` (scope, lawyer's opinion document, CNDP reference, who, when), written only by the admin CLI; the database function behind `set-ai-switch` refuses the `bank_statement` type with `clearance_missing` while no row exists. Off, and impossible to switch on, until recorded (review M12). |
| Storage | Salary columns not granted to `app_user`; RIB encrypted with the 0064 company key; payslip PDFs, statement files, export packs in locked Drive folders, downloads logged; no salary, RIB or statement line in logs or error bodies. |
| Outside accountant | A named login, a recipient of company data; receives no personal payroll data (2.1). |
| For the lawyer (Question 6) | The CNDP formality for payroll and for CIN; the outside accountant as recipient; keeping periods for payroll papers; and one path that already exists and is outside this document: a payslip or statement photographed into the Boîte de réception may be read by the inbox AI reader when that reader is on (0115 header says such papers arrive there; I did not trace the reader's class filter). |

---

## 3. Phases, numbers, merge order

### 3.1 Phases

| Phase | Content | Days | Needs | Gate (hand-computed where money is involved) |
|---|---|---|---|---|
| **X0** Foundations | `legal_parameters` + CLI; audit read rules + masking; `bank_accounts` | 6 | nothing | An `audit.view` holder without `payroll.view` reads 0 rows of a listed test table; a masked row shows `[masqué]`; a parameter read on 2026-03-15 returns the row valid that day, a missing one → `parameter_missing`. |
| **D** E-invoice file F1 | 2.4 | 5 | nothing | The 1 750,00 invoice and its 600,00 credit note validate against the OASIS schemas; totals equal stored centimes. |
| **B1** Bank import + matching | 2.2 steps 1–6, masking, screens | 18 | X0 | The 177 350,00 statement balances; the 177 530,00 one stops with gap 180,00; 5 lines handled as listed; Finance reads the wage line masked. Two real (redacted) statements per pilot bank parse to their printed closing. |
| **A** Accountant export | 2.1 | 11 | X0 + ledger Blocks A–F merged | 5 lines, 1 750,00 = 1 750,00; same sha256 twice; `BROUILLARD` on an open month; the fiduciaire imports one real locked month and his trial balance equals ours to the centime, no entry re-typed. |
| **B2** Bank accounts in the ledger | links, reclass, reconciliation, checks | 6 | B1 + ledger Block C merged | Books 189 850,00 − 12 500,00 = statement 177 350,00; reclass Dr 514101 / Cr 5141 and `bank_unassigned` = 0; `expectLedgerClean`. |
| **C1** Payroll data + engine | tables, rubrics, engine, golden slips | 14 | X0, **Ali names a pilot** | The four golden cases of 2.3 to the centime (3 217,47; 539,34; 268,80; 4 663,00), from the accountant-checked workbook. |
| **C2** Pay runs, advances, payments, slips | week / quinzaine / month, cash and bank, PDF, own slip | 14 | C1 | A 4-week month paid weekly ends at the monthly figures; advance recovered; `rate_unverified` blocks validation; leak probes green. |
| **C3** Payroll in the ledger | builders, checks | 5 | C2 + ledger merged | The week-2 entry of 2.3 (900,00 = 60,66 + 300,00 + 539,34; employer 189,81); 4441 = 250,47; `expectLedgerClean`. |
| **C4** Declaration data | CNSS and IR tables; files once the layouts are on record | 8 | C2 + Question 9 | The month's table equals the accountant's own file for one real month. |
| **C5** Payroll screens | new web app `paie` | 9 | C2 | Ali and RH run one real period beside their current method. |
| | **Total** | **96** | | Bank 24, payroll 50. Rough, not measured, same footing as the ledger's 57 (67 as built). |

Can start now, beside the ledger: X0, D, B1. Must wait for the ledger merge: A, B2, C3. Each money phase ends with a REVIEW STOP (security read + verdict by a different agent than the builder), as in the ledger plan.

### 3.2 Migration numbers (checked today on main, every local and remote branch, all 120 worktrees' branches)

| Range | State |
|---|---|
| ≤ `0224` | on main (deployed) |
| `0225` | taken: `claude/voice-chat-gemini` (`0225_voice_chat`) |
| `0226`–`0229` | free, **left unused on purpose**: a number below the ledger block runs before the ledger on an empty database but after it on the live server; using only higher numbers avoids that case for free |
| `0230`–`0249` | ledger (held in STATUS.md; `0230`–`0243` used on `night-shift/2026-11-20-ledger`). **Also used by the Gemini fix branches: `0230`–`0239`, `0242`, `0245`–`0250`** → Question 2 |
| `0251`–`0259` | free; left for the lead to renumber the Gemini fixes |
| **`0260`–`0263`** | **X0**: `0260_legal_parameters`, `0261_audit_read_rules`, `0262_bank_accounts`, 0263 spare |
| **`0264`–`0267`** | **A**: `0264_ledger_export`, rest spare |
| **`0268`–`0275`** | **B**: `0268_bank_statements`, `0269_bank_matching`, `0270_bank_line_ops`, `0271_treasury_bank_links` (B2), `0272_bank_reconciliation` (B2, restates the checks union), rest spare |
| **`0276`–`0291`** | **C**: `0276_payroll_reference`, `0277_payroll_engine`, `0278_pay_runs`, `0279_staff_payments`, `0280_payslips`, `0281_payroll_ledger` (C3, restates the checks union), `0282_payroll_declarations`, rest spare |
| **`0292`–`0295`** | **D**: none used in F1; held for F2 |
| `0296`–`0299` | final-verdict fixes. Next free after this document: `0300` |

No renumbering at merge. The lead writes the hold of `0260`–`0299` into `STATUS.md` before the first task, after re-running `git ls-tree --name-only main db/migrations/ | tail` and the branch scan.

### 3.3 Merge order and the shared files (review M9)

- **One integration branch**, `integration/ledger-ext`, cut from `main`. Feature branches (`feature/ext-x0`, `-einvoice`, `-bank`, `-export`, `-payroll`) are cut from it and merge back into it **one at a time**; the next one rebases before its review.
- **Order into main:** the ledger first. Then the integration branch merges main and goes to main phase by phase: X0, D, B1, A, B2, then C1–C5. Phases are independent at the database level except the "Needs" column; a migration may reference only objects of an already merged lower range or of its own range.
- **One owner of the shared lists: the lead (integrator).** At each merge he sets the health pin in `api/test/health.test.ts` to the highest file present and writes `db/README.md` and `STATUS.md`. Feature branches append to the other lists, at the end and in their own block: `PERMISSIONS` / `TEMPLATE_ROLES` / `MATRIX`, `web/src/apps/permissions.ts`, the finance-template pin, `SENSITIVE_COLUMNS`, `AUDITED_TABLES` / `NOT_AUDITED` (+ a new `MASKED_AUDIT_TABLES`), the rls-meta `ALLOWLIST`, `READ_OPS`, `setup-ops`, the three error lists, `web/src/i18n/fr/`, `contract/src/index.ts`, `api/src/registry/index.ts`.
- **Two files restate the ledger's checks union** (`0272`, `0281`), each from the latest body on the integration branch; they are never open on two branches at once.
- New ops are general apps (Comptabilité, Paie), not in the construction pack; the payroll inputs read pointage data but add no pack op (`CLAUDE.md` rule checked).
- On PostgreSQL 16, once per phase: full suite from an empty database, and the "live order" (main's files first, then the phase's).

---

## 4. Edits needed in the ledger plan (the lead applies; I did not edit it)

| # | Where | Edit |
|---|---|---|
| E0 | header | Say which text is the authority: bring `main`'s copy to the as-built revision 6, or name the build branch. This document was checked against both. |
| E1 | "Not in this plan" | Replace "Payroll — later plan", "Bank statement import and bank reconciliation", "Several bank accounts chosen per payment" and the e-invoicing line with a pointer to this spec. Keep the rest. |
| E2 | Task 3 rule keys (fixed list + CHECK + seed / `ledger_rule_defaults`) | Add `wages_gross`, `social_charges`, `wages_payable`, `social_payable`, `wage_tax_payable`, `staff_advances`. Defaults in the seed only, all [Verify — accountant]. Added by `0281`, not by a ledger file. |
| E3 | D1 `ledger_account_rules` scopes | Add scope type `bank_account` for key `bank` (`0271`). D4 treasury table: "5141 = bank, account not yet known; each bank account has its sub-account". |
| E4 | D2 trigger table, Task 8 | Three more source tables: `pay_runs` (`validate`), `staff_payments` (`pay`), `treasury_bank_links` (`assign`). `events_posted`, the replay and the carry-in must cover them. Preferred: one function `app._ledger_sources()` listing the source tables, so an extension adds a row instead of restating three functions. If the build is past that point, `0272` / `0281` restate them. |
| E5 | D5 close checklist, checks | Information rows "bank lines not matched in this month" and "pay runs not validated"; "wages posted" reads payroll when it is live. D5 late rule: pay runs, wage payments and bank reclass entries are own-money events → `refuse`. |
| E6 | Task 6 | `_ledger_holding_account` and the bank side of the expense and cash builders read `treasury_bank_links` (restated once in `0271` from the latest body + one lookup). Trigger name `bank_account_default` must sort before `ledger_post`. |
| E7 | D8 | "4 new codes → 80" stays; add a line: this spec adds 10 (→ 90) and two roots to `ADMIN_EXCLUDED`. No change to the four ledger codes. |
| E8 | D9 web | Screens `export-comptable`, `releves-bancaires`, `rapprochement` join `web/src/apps/comptabilite`; payroll is a new app. |
| E9 | Risks 6 and 8 | Point to B2 (several banks) and C3 (wages in the books). |
| E10 | Migration numbers | Record `0243` as used; note `0260`–`0299` held by this spec; settle the Gemini collision. |

Nothing above changes a ledger decision (table names, rollback on failed posting, stock method, `period_locked`, permissions D8).

---

## 5. Risks

1. **Two versions of the ledger plan.** Main says revision 3, the code being built follows revision 6. A hook written against the wrong one costs rework. Guard: only names common to both are used; E0.
2. **Migration numbers already collide** inside the ledger block (Gemini fixes), and `0225` is taken. Unsettled, the first merge breaks the second. Guard: Question 2 before any task.
3. **Payroll figures are unverified.** A wrong rate is a wrong payslip and a wrong declaration. Guard: dated rows, `rate_unverified` at validation, golden slips signed by the accountant, two months beside the current method (design §9).
4. **File layouts unknown** (Damancom, IR 9421, the accounting-entries file, the fiduciaire's import). C4 and the export profile can stall on a document only a portal user or the fiduciaire can give.
5. **Privacy limits that remain** (2.2, 2.3): the uploader of a statement, the person paying cash, tiny companies, an advance amount without a name, an unmarked wage transfer.
6. **Bank PDFs differ per bank and change without notice.** One parser per layout, each with real redacted samples; scanned statements are typed by hand in v1.
7. **The month-to-date method may not be the accountant's practice.** If he wants weekly acomptes + one monthly slip, C2 changes (the engine does not).
8. **New money tables and the ledger's blind spot** (ledger risk 5): `events_posted` knows only listed sources. Guard: E4.
9. **Switching payroll posting on mid-year** can double wages already posted by hand. Guard: the refusal and warning list in 2.3.
10. **The e-invoice file may not match the DGI's profile.** Accepted: 5 days at risk, profile isolated in one file, nothing shown to users.
11. **Shared-file conflicts** between parallel branches. Guard: 3.3.
12. **Effort is an estimate.** Payroll is the least certain (50 days, unknown formats).

---

## 6. Not built, with reasons

| Not built | Reason |
|---|---|
| E-invoice state machine, signer, outbox, gateway, posting gate, switch | No DGI decree or specification found; DECISIONS 2026-11-20 |
| AI reading of bank statements; any AI in payroll | Law 09-08; no lawyer opinion or CNDP step on record |
| Filing on Damancom, SIMPL or any portal; storing portal logins | A legal act; the accountant's |
| `misc_payments`; booking of LCN discount (5520), agios, loan schedules | Would be booked wrongly; flagged for the accountant |
| Lettrage, hash chain on entries, columns on `ledger_lines` | The ledger is append-only and matching stays `payment_allocations`; no legal duty shown |
| Excel workbook export | Needs a heavy library; CSV first, on request later |
| Outside accountant inside the ledger screens or posting entries | Would need the `costs.view` closure (employee data) |
| Withholding on fees paid to individuals and non-residents; Mosaid's company withholding VAT from its own suppliers | Not designed; ask the accountant (the DGI notice of 23/08/2024 says taxable buyers do withhold in some cases) |
| Dunning letters, doubtful-debt provisions, livre d'inventaire, liasse, depreciation | Outside these four features; listed by the review and the ledger plan |
| ANAPEC and other exempt contracts, CIMR and mutuals, leave balance beyond paid / unpaid days, end-of-contract pay, wage garnishment | Later, with the accountant, once the basic slip is accepted |
| Recomputing `employees.hourly_cost_centimes` from payroll | Moves project margins; stays a proposal for `wages.edit`, later |

---

## 7. Open questions (each with a default)

**Block starting:**

1. **(Ali) Which phases now?** Default: X0, the e-invoice file and bank import (29 days) beside the ledger; export right after the ledger merge; payroll not started. **Does a pilot need payroll?** No answer = payroll stays unbuilt.
2. **(Lead, then Ali for the merge) Migration numbers.** The Gemini fix branches sit on `0230`–`0250`. Default: the ledger keeps `0230`–`0249`; the Gemini fixes move to `0251`–`0259` before either merges; `0260`–`0299` held for this spec in `STATUS.md`. Blocks every phase.
3. **(Ali) Two real statements per bank the pilots use** (PDF as downloaded, or Excel), names blacked out. Blocks the B1 parsers. Default: start with CSV / Excel only.

**Block one phase, not the start:**

4. **(Lead) Ledger authority:** revision 3 or the as-built revision 6 (E0)? Default: revision 6. Blocks A, B2, C3.
5. **(Fiduciaire) Which software, and one sample import file?** Default: generic CSV. Blocks acceptance of A.
6. **(Lawyer) CNDP:** formality for payroll and CIN numbers (art. 12), the outside accountant as recipient, keeping periods, the inbox reader and payslips. Default: payroll is built but not switched on for a real company. Blocks payroll go-live and any AI on statements.
7. **(Accountant) Weekly / fortnightly pay:** month-to-date deductions on each slip (default), or weekly acomptes + one monthly slip? IR evened over the year? Are tâcherons salaried pieceworkers (default, they are in `employees`) or suppliers? Rounding? Blocks C2.
8. **(Accountant) The signed rate sheet** with the official text for each: CNSS, AMO, training tax, ceiling, IR scale and allowances, SMIG / SMAG and dates, work-accident rate, payslip mentions. Default: test values, validation blocked. Blocks any real pay run.
9. **(Ali or accountant, with a portal login) The official notices:** Damancom e-BDS and "fichier préétabli" layout, the DGI's 9421 file. Default: C4 gives tables, not files. Blocks C4 files.

**Do not block:**

10. **(Ali) Admin role and payslips.** Default: admin cannot read them; you tick it.
11. **(Ali) Outside accountant:** export desk only (default), or the Finance role with its view of employees and rates?
12. **(Accountant) Payroll journal and accounts:** journal `OD` (default) or a pay journal of its own; accounts behind the six keys of E2.
13. **(Ali) Who uploads bank statements?** Default: owner or Finance; that person sees the bank's paper, wage transfers included.
14. **(Ali) Very small teams:** with one or two employees the wage total in the books is that person's pay for anyone holding `ledger.view`. Default: accepted.
15. **(Accountant) Cash wages:** one cash-book row per batch (default) or per person?
16. **(Ali) E-invoice:** file generator and tests only until the DGI publishes (default). OK?

---

## Appendix A — Review findings (33)

ACCEPT = fixed in this document. COVERED = already decided by the ledger plan; not redone here. No finding is rejected.

| id | Disposition | One line |
|---|---|---|
| B1 | ACCEPT | Written from main at 0224; ranges `0260`–`0299` after a scan of every branch; no renumbering rule (0, 3.2). |
| B2 | ACCEPT | No second ledger. `ledger_*` names, rollback, stock method, locked months and D8 are used as they are; changes are the list in section 4. The draft's queue, "brouillard" ledger and `misc_payments` are dropped. |
| B3 | COVERED | Ledger D4 / D7 post holdbacks and count withheld VAT once (rev 3 at the invoice date; as built, at the withholding date in `ledger_vat_withholdings`). Here the export and the UBL file only copy stored amounts; holdbacks are not mapped to UBL (2.4). The DGI notice was read (Appendix B). |
| H1 | COVERED | Ledger D2 / D6 (`ledger_settings` FOR SHARE, activation FOR UPDATE). The new builders go through the same `_ledger_post`; nothing is written when the ledger is off. |
| H2 | COVERED + ACCEPT | Ledger D5. Pay runs, wage payments and bank reclass entries are own-money events → `period_locked` (E5). |
| H3 | COVERED | Ledger D7 (advances, `ledger_opening_vat`, catch-up rule). |
| H4 | COVERED | Ledger D8. `ledger.export` requires `ledger.view`; the one exception is argued in 2.5. |
| H5 | ACCEPT | `comptable_externe` = export desk only, no closure, no Drive, no employee data (2.1, 2.5). |
| H6 | ACCEPT | (a) bank labels masked, file restricted; (b) cash rows per batch, no name; (c) no `misc_payments`, `staff_payments` behind `payroll.view`; (d) payroll papers and statement files never in the pack. Limits stated (2.2, 2.3). |
| H7 | ACCEPT | `payroll.pay` requires only `cash.view` and reads name + net of unpaid batches (2.5). |
| H8 | ACCEPT | `payments` untouched; `treasury_bank_links`; plain 5141 = unassigned; reclass entry; deposits linked (2.2 B2). |
| H9 | ACCEPT | Week / quinzaine / month, month-to-date engine, no-login workers, signed pay sheet; portal gate replaced (2.3). Art. 363–364 read on the official text. |
| H10 | COVERED | Ledger D3; as built, monthly by default after the accountant's answer. Not this document's subject. |
| H11 | COVERED | Ledger D4 / D7 (`vat_deductible`, 34551 / 34552, cash ceiling). |
| H12 | COVERED + ACCEPT | Ledger D6 speed targets. Here: imports capped by the 0195 limits, confirm in chunks of 50, no per-line savepoint, payroll compute is a pure function. |
| M1 | COVERED | Ledger Global Constraints (lock rule). The wage payment takes the cash-box lock through `_post_cash` like `record_payment`; no new function locks settings or a period FOR UPDATE. |
| M2 | ACCEPT | Only locked months are final; open months are `BROUILLARD`; an unlock after export flags the batch (2.1). |
| M3 | ACCEPT | No column on ledger lines; matches in `bank_matches`; no lettrage (2.2). |
| M4 | ACCEPT | `audit_read_rules` + masking trigger + meta-test in X0 (2.0 b). |
| M5 | ACCEPT | Template table rewritten from the code; admin gets `bank.*`, never `ledger.*` or payslips (2.5). |
| M6 | ACCEPT | F1 = generator + schema check + tests; everything else is F2 (2.4). |
| M7 | ACCEPT | One bank credit is matched to a done `bank_deposits` slip (2.2 step 3). |
| M8 | ACCEPT | Escompte, agios, loans, CNSS and tax debits are flagged for the accountant, not booked by the screen (2.2 step 5). |
| M9 | ACCEPT | One integration branch, the lead owns the pin and the docs, reserved ranges, serial merges (3.3). |
| M10 | COVERED | Ledger numbers are per journal and fiscal year (D5). Payslips use the calendar year of the period in `document_counters`. |
| M11 | ACCEPT | Listed in section 6; supplier withholding goes to the accountant. |
| M12 | ACCEPT | No AI on statements in v1; `legal_clearances` gate designed; art. 43–44 read on the CNDP copy (2.6). |
| M13 | ACCEPT in part | Amounts cannot be masked in a ledger that must balance. Lines are sums, no name; the limit for one- or two-person teams is put to Ali (Question 14). |
| L1 | ACCEPT | Section 1 rewritten from main, with 0035, 0132 / 0133, 0165, 0167, 0195, 0197, 0199, 0217. |
| L2 | ACCEPT | No hash chain. Only a sha256 per exported file. |
| L3 | COVERED | Ledger rule keys `cash_shortage` / `cash_surplus`. |
| L4 | ACCEPT | SMIG / SMAG amounts and dates stay [Verify]; dated rows; the decree was not opened. |
| L5 | ACCEPT | No payment means from allocations in the UBL file. |

---

## Appendix B — Sources read on 2026-11-21

**Official pages opened and read**

| Source | What it confirmed |
|---|---|
| Code du travail, consolidated version of 26 October 2011, Ministry of Justice — adala.justice.gov.ma/api/uploads/2024/04/30/code du travail-1714463246806.pdf | Art. 201, 350, 356–358, 363, 364, 370–372, 386 as quoted in 2.3. Later amendments not checked. |
| Loi 09-08, CNDP copy (BO n° 5714 of 5 March 2009) — cndp.ma/wp-content/uploads/2023/11/Loi-09-08-Fr.pdf | Art. 1 (sensitive data), 12, 43, 44 as quoted in 2.6. |
| DGI notice of 23/08/2024 — finances.gov.ma/fr/pages/detail-actualite.aspx?fiche=6947 | VAT withheld at source on operations from 1 July 2024; CGI art. 117 (IV and V); 75 % with a tax-compliance certificate, 100 % without; public bodies 75 % in all cases on listed services. Used for B3 only; the ledger stores the amount on the certificate and codes no rate. |
| DGI, Rapport d'activité 2025 — finances.gov.ma/Publication/dgi/2026/rapport-activité-2025-DGI.pdf | The e-invoicing portal has been developed (issue, send, receive; later events); the electronic reception of accounting-entry files is being generalised. No date, format or decree in it. |
| OASIS UBL 2.1 — docs.oasis-open.org/ubl/UBL-2.1.html | OASIS Standard, 4 November 2013; Invoice-2 and CreditNote-2 namespaces. Schema licence text not read to the end. |
| npm registry: `xmllint-wasm` 5.3.0, `yazl` 3.3.1, `fflate` 0.8.3, `exceljs` 4.4.0 | Licence, dependencies, install scripts as stated in 2.1 and 2.4. |

**Could not confirm — everything below is [Verify] and no figure from it is used as fact**

| Point | What happened | Who confirms |
|---|---|---|
| CNSS, AMO, training-tax rates and the 6 000 DH ceiling | cnss.ma would not open (certificate error); a search summary of its pages shows undated figures | accountant, from cnss.ma or the decree |
| IR scale, allowances, family deductions | no official CGI 2026 text opened; secondary sites disagree (top rate 37 % or 38 %) | accountant, CGI on tax.gov.ma |
| SMIG / SMAG 2026 (décret n° 2.25.983) | press only; the Bulletin Officiel not reached; SMAG date conflicts | accountant, Bulletin Officiel |
| E-invoicing decree, calendar, format, signature | nothing official found; press says under review | Ali to watch tax.gov.ma |
| Damancom e-BDS and "fichier préétabli" layouts; DGI 9421 schema | not public; only the 2010 Simpl-IS EDI notice exists online | portal user (Question 9) |
| Accounting-entries file columns (CNC avis n° 24), fiduciaire formats | not opened | accountant, fiduciaire |
| Payslip mentions (arrêté cited as n° 346-05), payroll and accounting keeping periods | secondary sources only | accountant, lawyer |
| RIB structure (24 digits) | secondary sources disagree on the split; the design stores it as an encrypted string, no check | bank |
| CNDP list of adequate countries; which formality applies to AI providers abroad | not read | lawyer |

**Project files read:** ledger plan revision 3 (main) and revision 5 / 6 (build branch); the blocked draft and its review; `CLAUDE.md`, `PROJECT.md`, `DECISIONS.md` (2026-11-17 to 2026-11-20), `STATUS.md` (ledger and migration lines); design doc §5, §6.6–6.8; `db/src/permissions.ts`; migrations 0007, 0010, 0013, 0029, 0032, 0033, 0034, 0064, 0080, 0105, 0106, 0133, 0167, 0197, 0199, 0217, 0219, 0220 (tables and headers); the as-built `0235_ledger_post_treasury.sql` (function names); `api/test/health.test.ts`, `api/test/read-ops.ts`, `db/src/migrate.ts`, `api/package.json`. Not found in the repository: the context brief and QA reports named by the ledger plan (`ledger-context.md`, `qa-accounting.md`, `qa-technical.md`). Not opened: migrations 0016, 0054, 0055, 0165, 0195 (what is said about them comes from other files' headers and from the review); 0035 and 0132: table definitions only. `app._post_cash` and the readers of `cash_movements.kind` must be read before C2 is coded.

# W5-2 — Cash Forecast (Research & Spec Draft)

**Date:** 2026-12-01 | **Wave:** 5 (Docs-only draft for architecture) | **Status:** Draft

---

## 1. The User Problem

A Moroccan SME owner often has money in the bank today yet still cannot answer the single question that keeps them awake: *"Will I have enough money on the 30th to pay salaries, CNSS, taxes, and the supplier bills and cheques coming due?"* Because open customer invoices, supplier bills, post-dated LCNs, issued cheques, payroll, and VAT live in different places—and many owners prefer simple numbers and visual green/red signals over dense accounting tables—they only discover a cash shortfall when a cheque bounces or payroll day arrives. They need one plain, visual timeline showing what cash they have now, what is due in, what must go out (with payroll shown only as one total line on screen), and the exact day their balance could dip below zero.

---

## 2. What Mosaid Already Has (Reusable)

- **Open customer invoices & due dates:** `public.invoices` (`db/migrations/0029_invoices.sql`), `public.customers.payment_terms_days`, `public.payment_allocations` (`0033_payments.sql`). Canonical unpaid amounts and due dates come from `app.document_open('in', ...)` (`0074_document_open_and_money_once.sql`) and `app.receivables_aging(as_of)` (`0033_payments.sql`, `0906_aging_released_reallocated.sql`). Ops: `invoices.list`, `receivables.aging`, `accounting.dashboard` (`api/src/registry/invoicing.ts`, `api/src/registry/accounting.ts`). Screens: `web/src/apps/accueil/NextReceipts.tsx` (already buckets customer inflows at +7d/+30d), `web/src/apps/comptabilite/rapports.tsx` (`BalanceClients`).
- **Supplier bills due:** `public.supplier_invoices` (`0026_supplier_invoices.sql`), `public.expenses` (`0034_expenses_and_vat_summary.sql`), `app.document_open('out', ...)` (`0074`), `app.payables_aging(as_of)` (`0033`). Ops: `bills.list`, `payables.aging`, `bills.late_list` (`api/src/registry/accounting.ts`, `api/src/registry/portfolio.ts`). Screens: `web/src/apps/comptabilite/fournisseurs.ts`, `BalanceFournisseurs`, `web/src/apps/comptabilite/hors-delai.tsx`.
- **Cheques & LCN (given and received):** `public.payments` (`0033_payments.sql`, `direction IN ('in','out')`, `method IN ('cheque','lcn')`, `status IN ('recorded','deposited')`, `due_date`, `paid_on`), `public.issued_instruments` (`0991_issued_instruments.sql`, `state IN ('prepared','printed','given')` linked via `payment_id` once given). SQL helper `app.instruments_due(p_until)` (`0033_payments.sql:694`) already exists in DB (not yet exposed as an op). Ops: `instruments.list`, `issued.list` (`api/src/registry/portfolio.ts`, `api/src/registry/issued-instruments.ts`). Screen: `web/src/apps/comptabilite/portefeuille.tsx`.
- **Starting bank & cash balances:** `public.cash_registers`, `public.cash_movements`, `public.bank_balance_entries` (`0032_cash.sql`), `public.bank_accounts` (`0262_bank_accounts.sql`), `public.bank_statements` (`0268_bank_statements.sql`). `app.cash_position_detail()` (`0565_small_dead_ends.sql:320`) already resolves current cash + latest reconciled bank statement or manual bank balance snapshot. Screens: `web/src/apps/comptabilite/dashboard.tsx` (`ComptaDashboard`), `web/src/apps/accueil/page.tsx`.
- **Payroll totals & AI privacy wall:** `public.pay_runs` (`0956_pay_runs.sql`), `public.payslips` (`0959_payslips.sql`: `net_to_pay_centimes`, `ir_centimes`, `employer_total_centimes`), `public.ledger_pay_run_events` (`0960_payroll_post.sql`: aggregated CGNC accounts `4432` net, `4441` CNSS, `4443` CIMR, `44525` IR). Hard AI wall already enforced by `app._payroll_ai_channel()` (`0950_payroll_permissions.sql`) and `app._ledger_ai_hidden_entries` (`0971_ledger_ai_payroll_wall.sql`), tested by `api/test/ai-ledger-payroll-scan.test.ts`.
- **VAT & tax dates:** `public.ledger_settings` (`0300_ledger_core.sql`: `vat_regime`, `vat_period`), `public.vat_returns` (`0311_ledger_vat.sql`), `public.finance_agent_settings` (`0706_finance_agent_core.sql`). SQL helpers `app._finance_vat_deadline()` / `app._finance_vat_target_period()` (`0706`) and `finance._compute_vat_section()` (`0708_finance_letter_engine.sql`) already compute target VAT period, legal due date, and estimated VAT due. Screen: `web/src/apps/comptabilite/finance/FinanceLettersPage.tsx`.

---

## 3. What Is Missing

- **Data & SQL engine:**
  - A cash forecast SQL function + Fastify op (e.g., `cash_forecast.timeline`) combining starting balance (`cash_position_detail`), open invoices/bills by `due_date`, pending cheques/LCN (`instruments_due`), estimated VAT due, and—for authorized human sessions only—**one aggregated payroll total line** (net salaries, CNSS, IR) without double-counting bills already covered by pending cheques/LCN (`state = 'in_payment'` in `document_open`).
  - A lightweight **recurring fixed-expenses** table (rent, utilities, loan repayments, accountant fee) so regular outflows not backed by supplier bills can be projected.
  - **Payroll & tax settlement flags** (payroll C8/C9 in `2026-11-30-payroll-architecture.md` are not built yet): a way to know whether this month's salaries, CNSS, IR, or declared VAT have already been paid, plus a fallback estimate from the previous validated `pay_run` when the current month's run is not yet open.
  - **Bank balance roll-forward:** `cash_position_detail()` returns the last statement/manual snapshot as of `bank_as_of`; needs optional roll-forward of cleared bank payments/expenses since `bank_as_of` (or a clear "as of date" warning when stale).
- **Screens:**
  - A dedicated, simple **"Trésorerie prévisionnelle"** screen (30 / 60 / 90-day view + "On the 30th" answer card: green OK / red shortfall + exact lowest-balance date), drill-down list by date, and a simple form to add/edit recurring fixed costs.
  - An owner home tile on `web/src/apps/accueil/page.tsx` showing the 30-day low-point alert.
- **External services:** None required for v1 (no bank-feed API needed; uses Mosaid's own records and bank balance snapshots).

---

## 4. Moroccan Rules & Facts

- **TVA (VAT) declaration & payment:** Mandatory electronic filing/payment via DGI SIMPL before the **last day of the following month** (monthly regime if prior-year taxable turnover ≥ 1,000,000 MAD; quarterly regime if < 1,000,000 MAD, due before the last day of the month following the quarter). Source: DGI — [tax.gov.ma](https://www.tax.gov.ma).
- **IR sur salaires (withheld income tax):** Due by the **last day of the month following** the salary month via SIMPL-IR (CGI art. 174-I). Source: DGI — [tax.gov.ma](https://www.tax.gov.ma).
- **CNSS / AMO (Damancom):** Monthly salary declaration (BDS) and contribution payment due by the **10th of the following month** on Damancom. Source: CNSS — [cnss.ma](https://www.cnss.ma) / [damancom.ma](https://www.damancom.ma) (*exact statutory grace/weekend shift rules: à vérifier with the accountant, matching `2026-11-30-payroll-architecture.md` §2.1 #26*).
- **IS (Corporate tax) installments (acomptes):** Four quarterly installments due by **31 March, 30 June, 30 September, and 31 December** (25% each of prior-year IS), plus balance (reliquat) by 31 March (*à vérifier for SME exemptions/minimum contribution timing*). Source: DGI — [tax.gov.ma](https://www.tax.gov.ma).
- **Cheque vs. LCN timing (Code de commerce, Loi n° 15-95):**
  - A **cheque** is legally **payable on sight** (art. 267: any post-dated mention is legally void; presentation period is 20 days in Morocco under art. 268). In practice SMEs often agree on a deposit date (`payments.due_date`), so the forecast should warn that **issued cheques can legally be cashed immediately**, regardless of agreed date.
  - An **LCN (Lettre de Change Normalisée)** is a true credit instrument with a legally binding **fixed due date** (`payments.due_date`). Source: Code de commerce (Loi n° 15-95) — [finances.gov.ma](https://www.finances.gov.ma) (*exact current text after Loi 71-24 reforms on cheques: à vérifier*).

---

## 5. Risks

- **Money / false reassurance:** Stale bank balances, unrecorded cash expenses, or optimistic customer invoice due dates (clients paying 30–60 days late in Morocco) can make the forecast look green when the bank account will actually bounce a cheque. Mitigation: separate "confirmed/committed" outflows (issued cheques, LCN, payroll, taxes) from "expected" customer inflows, flag stale bank balances (>7 days), and clearly warn that issued cheques can be presented at any time.
- **Double-counting:** Summing `document_open` and `payments` naively can double-count, or omit un-handed `issued_instruments` (`prepared`/`printed`). Must reuse `app.document_open` (`open_centimes` already excludes `in_payment` allocations) and exclude `issued_instruments` where `state = 'given'`.
- **Privacy (HARD RULE):** **No HR or payroll data may ever be sent to any AI model, voice/text chat, or MCP connector.** The forecast op must check `app._payroll_ai_channel()` and `payroll.view`: on screen for authorized humans, payroll appears only as **one aggregated total line** (no employee names or individual pay); for any AI channel, payroll lines must be strictly excluded (or the entire forecast endpoint blocked from AI channels).
- **Security:** Gate forecast access behind `payments.view` / `accounting.view`, and gate the payroll total line behind `payroll.view` so staff without payroll rights cannot infer salary totals.
- **Cost:** Zero external API cost; pure PostgreSQL computation over existing tables.

---

## 6. Open Questions for Ali (Max 3)

1. **Late customer invoices in the forecast:** If a customer invoice is already 45 days overdue, should it be excluded from "expected cash in" by default (safer—avoids false optimism) or shown in a separate "Overdue — uncertain" bucket?
2. **Cheques given with an agreed future date:** Should issued cheques always count as **immediate cash out (today)** to reflect Moroccan law (art. 267), or sit on their agreed `due_date` with an "At-sight risk" warning badge?
3. **Payroll visibility for non-owner users:** When a user has accounting access (`payments.view`) but NOT `payroll.view`, should the forecast hide the payroll line with a notice ("Payroll excluded"), or should the cash forecast screen be owner/payroll-authorized only?

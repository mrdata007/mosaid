# W5-3 — Automatic Debt Collection (Research & Spec Draft)

**Date:** 2026-12-01 | **Wave:** 5 (Docs-only draft for architecture) | **Status:** Draft

---

## 1. The User Problem

Moroccan SMEs lose cash every month not because they have no sales, but because chasing late customers is awkward, manual, and easy to forget. An owner who does not read long reports needs a single clear list of *"who owes me money and how late they are"*, polite automatic reminders sent at chosen steps (such as 7, 30, and 60 days late) by email or tapped straight into WhatsApp via their phone's native share sheet (with no payment links and no per-message fees), and a bold warning before anyone on their team creates a new quote, order, or invoice for a client who already owes overdue money.

---

## 2. What Mosaid Already Has (Reusable)

- **Invoices, unpaid balances & aging:** `public.invoices` (`db/migrations/0029_invoices.sql`), `public.payments` & `public.payment_allocations` (`0033_payments.sql`). Canonical unpaid/overdue calculation: `app.document_open('in', ...)` (`0074_document_open_and_money_once.sql`, returns `open_centimes`, `state`, `overdue_days`) and `app.receivables_aging(as_of)` (`0033`, `0906_aging_released_reallocated.sql`). Ops: `invoices.list` (supports `'overdue'` filter), `receivables.aging`, `accounting.dashboard` (`api/src/registry/invoicing.ts`, `api/src/registry/accounting.ts`). Screens: `web/src/apps/comptabilite/rapports.tsx` (`BalanceClients`), `web/src/apps/comptabilite/clients.ts` (`FACTURES_LIST`), `web/src/apps/comptabilite/releve.tsx` (`ReleveClient`).
- **Clients, email prefs & credit risk:** `public.customers` (`0024_partners_and_checks.sql`, `0165_customer_credit.sql`, `0186_credit_hold.sql`, `0201_customer_mail.sql`: `email`, `preferred_language` `'fr'|'ar'`, `email_optout_at`, `credit_limit_centimes`, `max_overdue_days`, `credit_hold`). Ops: `customers.exposure` (`app.customer_exposure`: `oldestOverdueDays`, `bouncedCount`, `bouncedUnsettled`, `colour`), `customers.credit_check`, `customers.credit_hold` (`api/src/registry/credit.ts`), `customers.get_mail` / `customers.set_mail` (`api/src/registry/mail.ts`). Panels: `web/src/apps/ventes/CustomerMailPanel.tsx`, `web/src/apps/ventes/wholesale/CustomerCreditPanel.tsx`.
- **Existing email reminder pipeline (C1):** `public.mail_settings`, `public.mail_outbox` (`0202_mail_tables.sql`), `app.mail_c1_due()` (`0203_mail_customer_functions.sql`, `0450_mail_recipient_language.sql`), templates in `api/src/mail/templates.ts` (`renderC1`, FR + AR, already contains no payment link), HTTP mailer `api/src/mail/mailer.ts` (Brevo via `RECOVERY_EMAIL_*`), signed one-click unsubscribe `api/src/public/mail-unsubscribe.ts`, daily systemd timer `deploy/systemd/mosaid-mail.timer` running `api/src/cli/send-notifications.ts`. Settings UI: `web/src/apps/parametres/notifications.tsx`.
- **Invoice PDF rendering:** `api/src/pdf/render.ts` (`pdfkit`) and `api/src/pdf/routes.ts` (`POST /v1/documents/:kind/:id/pdf` cached in `FileStore`).
- **Late-payer warning partial precedent:** `QuoteCreditAlert` (`web/src/apps/ventes/wholesale/CreditAlert.tsx`) on `web/src/apps/ventes/devis.form.ts` and `OrderCreditAlert` on `web/src/apps/ventes/commandes.form.ts`.
- **Phone share sheet precedent:** `web/src/apps/comptabilite/finance/FinanceLettersPage.tsx:130-147` already uses `navigator.share({ title, text })` with clipboard fallback and server-side logging (`financeLettersMarkShared`).
- **Chatter / timeline:** `public.record_notes` (`0045_chatter.sql`) already supports `record_type IN ('invoice', 'customer')`.

---

## 3. What Is Missing

- **Data & backend logic:**
  - **Configurable reminder steps:** `app.mail_c1_due()` currently hardcodes weekly Mondays + levels 1/2/3 (7 days apart) per customer. Needs company-configurable overdue day steps (e.g. `7, 30, 60` days late), daily evaluation in `api/src/mail/schedule.ts` (instead of Mondays only), and per-invoice/step tracking (`invoice_id + step_days`) in `mail_outbox` or a dedicated `collection_reminders` log.
  - **Per-invoice / per-customer pause:** Today only global `email_optout_at` exists. Needs a "pause reminders" toggle per invoice (for disputed bills) and per customer (without unsubscribing them from statements).
  - **Email PDF attachment support:** `OutMail` (`api/src/mail/types.ts`) and `httpMailer` (`api/src/mail/mailer.ts` / `api/src/auth/recovery-http.ts`) send plain text only. Needs optional base64 attachment support (Brevo `attachment: [{ name, content }]`) and a headless invoice PDF builder callable from `send-notifications` and on-demand ops.
  - **Reminder text & manual share-log ops:** An op to generate the FR/AR reminder text (invoice number, date, amount due, days late — **no link**), send a one-off email reminder, or log a manual share-sheet/copy reminder (and surface sent reminders in `record_thread` chatter).
- **Screens:**
  - **Collection queue ("Relances / Qui me doit quoi"):** Actionable list of overdue invoices/clients showing days late, amount due, last reminder sent, pause button, 1-click "Send email" (with optional PDF), and 1-click "Share" (`navigator.share` → WhatsApp/SMS on phone, clipboard copy on desktop).
  - **Always-on "Late payer" warning before selling:** Current `CreditAlert` stays silent when `credit_limit_centimes` and `max_overdue_days` are `NULL` (the default) and is absent on unsaved quotes and free-form invoices. Needs an automatic overdue warning banner (using `app.customer_exposure`) on `devis.form.ts` (including new quotes), `commandes.form.ts`, `factures.new.tsx`, and `factures.form.ts`.
  - **Step configuration UI** in `web/src/apps/parametres/notifications.tsx` (pick days like 7 / 30 / 60, toggle "Attach invoice PDF", edit late-payer warning threshold).
- **External services:** None new. Reuses existing Brevo HTTP email provider (no WhatsApp Business API, no SMS gateway, no per-message fees).

---

## 4. Moroccan Rules & Facts

- **Loi n° 69-21 (payment terms & late-payment fines, amending Code de commerce Loi n° 15-95 art. 78-1 to 78-10):**
  - **Scope:** Applies to businesses and public commercial entities with annual turnover HT **> 2,000,000 MAD** (phased in: >50M MAD Jul 2023, 10M–50M Jan 2024, 2M–10M Jan 2025). Source: DGI / MEF — [tax.gov.ma](https://www.tax.gov.ma), [finances.gov.ma](https://www.finances.gov.ma).
  - **Legal payment terms:** **60 days** from invoice issue date by default; up to **120 days** if agreed in writing (up to **180 days** for specific seasonal sectors by decree). Source: [finances.gov.ma](https://www.finances.gov.ma).
  - **Monetary fine (amende pécuniaire):** Paid by the **late-paying debtor to the State (Trésor / DGI)**—**not to the creditor**—via quarterly SIMPL-Délais de paiement filings (even if zero late bills). Rate on invoice **TTC**: **Bank Al-Maghrib key rate** for the 1st month of delay (**2.25%** since 20 March 2025, maintained through 2026) + **0.85%** per additional month or started fraction of a month. Sources: Bank Al-Maghrib — [bkam.ma](https://www.bkam.ma); DGI — [tax.gov.ma](https://www.tax.gov.ma).
  - **Important product consequence:** Mosaid reminders **must NOT claim or invoice Loi 69-21 fines as money owed to the seller** (those fines go to the DGI). Reminders should stick strictly to the unpaid invoice principal (invoice number, date, amount due, days late). *Contractual late-interest clauses between private parties under DOC/Code de commerce: à vérifier before ever displaying penalty amounts.*
- **Email unsubscribe & personal data:** Under Moroccan Loi n° 09-08, automated emails to individuals/sole proprietors should honour opt-out (`mail-unsubscribe` already exists). Source: CNDP — [cndp.ma](https://www.cndp.ma).

---

## 5. Risks

- **Money / relationship damage:** Sending an automated reminder for a bill the client already paid (e.g., cheque received in cash/drawer not yet entered in Mosaid, or disputed invoice) damages client trust. Mitigation: require explicit opt-in per company, exclude `in_payment` invoices (pending cheques/LCN), offer 1-click per-invoice pause, and allow a "review before send" mode.
- **Privacy:** Zero HR/payroll data involved; no AI model is needed for template reminders (keep reminder generation deterministic, no AI call). Avoid putting sensitive account details in email subjects.
- **Security:** Strictly **no payment or login links** in reminder texts/emails (Ali's decision—also eliminates phishing/link-spoofing risk). Invoice PDFs attached to emails must only be generated for `posted` invoices belonging to that `company_id` and `customer_id`, with size caps and no leaked internal notes.
- **Cost:** Reuses existing Brevo email quota (`daily_cap` in `mail_settings`) and native `navigator.share` (0 MAD per WhatsApp share). Attaching PDFs increases outbound email bandwidth slightly but stays within standard transactional email plans.

---

## 6. Open Questions for Ali (Max 3)

1. **Default reminder behaviour for new companies:** Should automatic email reminders start **off** until the owner turns them on (current `mail_settings.master_on = false`), or start in **"prepare draft / notify owner to tap Share"** mode so owners without client emails still get value on day 1?
2. **Threshold for the "Late payer" warning before selling:** Should the warning banner appear as soon as a client has **any** overdue invoice (≥ 1 day late), or only after a configurable grace period (e.g., > 7 or > 15 days late, or any bounced cheque/LCN)?
3. **One email per invoice vs. one grouped reminder per client:** If a client has 3 overdue invoices, should automatic reminders group them into one email listing each invoice (number, date, amount, days late) or send one reminder per invoice step?

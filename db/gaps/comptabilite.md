# Comptabilité — what the database backs and what it lacks (updated 2026-11-18, steps A3: 0074 / 0075 and A3b: 0076)

Screen ids from `replica/odoo-catalogue/comptabilite.md`. Our database is invoice / payment / cash / VAT
based: there is **no general ledger** (no chart of accounts, journals, journal entries or reconciliation).
Every screen built on those is a stub or dropped until Fable writes a ledger data plan.

Money writes all need a fresh PIN (stepUp) and a `clientEventId` (same id + same content = the first
result, other content = `invalid_event`), except where noted.

| Screen | Catalogue | Ops / data | State |
|---|---|---|---|
| Factures clients list / form | C-10, C-11, C-12 | `invoices.list` (totals and group sums with `openCentimes` (0076), groupKey; filters `unpaid` / `paid` / `overdue`), `invoices.get` (+ `payments` with `allocationId`), `invoices.create` / `invoices.create_from_deliveries` (clientEventId, no PIN), `invoices.update` (draft only, no PIN; order ceiling `over_invoiced`, 0076), `invoices.post` (PIN) | live. Paiement badge / Montant dû / "il y a N jours": `paymentState`, `openCentimes`, `overdueDays` on every row (0074 `app.document_open`, one pass since 0076, same rule as the aging; null without payments.view) |
| Allouer un paiement / Annuler le lettrage | C-11, C-15 | `payments.allocate`, `payments.release_allocation` (payments.record, PIN, clientEventId) | live |
| Notes de crédit | C-13 | `invoices.list` filter `credit_notes`, `invoices.get`, `credit_notes.create` / `credit_notes.post` (PIN) | live; "Motif" text on the credit note: none (stub) |
| Montants clients à régler / relances | C-14, C-16 | `receivables.aging` (per customer); per-document rows: `invoices.list` filter `unpaid` / `overdue` with `totals.openCentimes` | live (data); `receivables.open_items` dropped (verdict A3); follow-up levels, letters, e-mails: none |
| Paiements clients | C-15 | `payments.list` / `payments.get` / `payments.record` / `payments.set_status` (`deposited`, `cleared`, `bounced`, `cancelled`; a cancelled cash payment posts a cash reversal) | live |
| Produits / Clients / Fournisseurs | C-17, C-18 | products / items / customers ops; `suppliers.list`, `suppliers.get / create / update` (0076 brief, customer twins) | live |
| Factures fournisseurs | C-20, C-21, C-23 | `bills.list` / `bills.get` (`withoutFile`, open amount, payments; filters `unpaid` / `paid` / `overdue` / `without_file`), `bills.propose` (with or without a file), `bills.update`, `bills.attach_file`, `bills.request_check`, `bills.confirm` (PIN), `bills.reject` | live. **Sans pièce** (0075, Ali 2026-11-18): a bill typed by hand may have no file; it shows `withoutFile` until a file is attached; confirming it needs the Checker's approval of its exact content (`check_required` otherwise) |
| Allocation fournisseurs | C-24 | `supplier_payments.allocate`, `supplier_payments.release_allocation` (supplier_payments.record, PIN) | live |
| Montants fournisseurs à régler | C-22 | `payables.aging`; per bill: `bills.list` filter `unpaid` / `overdue` | live |
| Remboursements | C-23 | none | stub |
| Paiements fournisseurs | C-24 | `supplier_payments.list` / `.get` / `.record` / `.set_status` | live |
| Notes de frais | C-25 | expenses tables (0034); no op yet | stub until an op is asked |
| Comptes bancaires | C-26 | manual bank balance only (`bank_balance_entries`) | stub |
| Tableau de bord (journal cards) | C-01 | `accounting.dashboard` (sales: drafts / unpaid / overdue; bills: to validate / unpaid / overdue; cash: app.cash_position; each section null without its codes), `cash.registers` | live (data); journals and "Écarts dans la séquence": stub |
| Pièces / Écritures comptables, Transferts automatiques, Écritures analytiques | C-30 … C-34 | none (no ledger) | stub / drop |
| Immobilisations | C-35 | none | stub |
| Rapprocher (lettrage), Rapprochement bancaire | C-36, C-38 | payment allocations only | stub (no reconciliation of bank lines) |
| Dates de verrouillage | C-37 | document date guards (`document_date_guards`, 0029) | not mapped (different meaning) |
| Rapports: Bilan, CPC, Flux, Résumé, Grand livre, Balance, Journal, Livre des tiers | C-40 … C-48 | none (no ledger) | stub |
| Rapport de taxes | C-44 | `vat.summary` (accrual + settled) | live (data); "Écriture de clôture": drop |
| Balance âgée clients / fournisseurs | C-49 … | `receivables.aging` / `payables.aging` | live (buckets 1-30 / 31-60 / 61-90 / 90+) |
| Paramètres, Configuration lists | C-60, C-61 … C-77 | VAT rates (`vat.rates`), `me.company.invoiceNumberFormat` / `isOwner`, owner-only `company.set_invoicing_live` and `company.set_invoice_number_format` (PIN) | mostly stub (fiscal positions, journals, accounts, payment terms tables do not exist) |

A3b (0076, REVIEW STOP money): `invoices.update`, `invoices.aggregate` (Analyse des factures C-51: rows / cols
status, customer, month, year; credit notes negative; openings and, by default, cancelled left out),
`suppliers.get / create / update`, `accounting.dashboard`, `checks.get` (the Checker's read of a bill without a
file: the bill as it is now + `contentChanged`; the Checker still has no purchases.view), the self-approval
guard (a non-owner who asked the check or proposed the bill -> `forbidden_role`; the owner allowed and shown
`selfApproved`; one switch `app._owner_may_self_approve()`), `openCentimes` in list totals / group sums,
`app._document_open_rows` in one pass (10 000 documents under 300 ms, test `db/test/money-a3b.test.ts`).
Dropped (verdict A3): `receivables.open_items` / `payables.open_items`, `cash.position` (inside the dashboard).
Still open: `vat.save_rate`, `company.set_prices_include_vat`, credit-note reason. The Achats reads are built (A3c,
no migration): see `db/gaps/achats.md`. `accounting.dashboard` reads `document_open('out')` once (A3c).

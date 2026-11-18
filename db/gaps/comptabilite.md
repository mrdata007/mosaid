# Comptabilité — what the database backs and what it lacks (updated 2026-11-18, step A3: 0074 / 0075)

Screen ids from `replica/odoo-catalogue/comptabilite.md`. Our database is invoice / payment / cash / VAT
based: there is **no general ledger** (no chart of accounts, journals, journal entries or reconciliation).
Every screen built on those is a stub or dropped until Fable writes a ledger data plan.

Money writes all need a fresh PIN (stepUp) and a `clientEventId` (same id + same content = the first
result, other content = `invalid_event`), except where noted.

| Screen | Catalogue | Ops / data | State |
|---|---|---|---|
| Factures clients list / form | C-10, C-11, C-12 | `invoices.list` (totals, groupKey; filters `unpaid` / `paid` / `overdue`), `invoices.get` (+ `payments` with `allocationId`), `invoices.create` / `invoices.create_from_deliveries` (clientEventId, no PIN), `invoices.post` (PIN) | live. Paiement badge / Montant dû / "il y a N jours": `paymentState`, `openCentimes`, `overdueDays` on every row (0074 `app.document_open`, same rule as the aging; null without payments.view) |
| Allouer un paiement / Annuler le lettrage | C-11, C-15 | `payments.allocate`, `payments.release_allocation` (payments.record, PIN, clientEventId) | live |
| Notes de crédit | C-13 | `invoices.list` filter `credit_notes`, `invoices.get`, `credit_notes.create` / `credit_notes.post` (PIN) | live; "Motif" text on the credit note: none (stub) |
| Montants clients à régler / relances | C-14, C-16 | `receivables.aging` (per customer); per-document rows: `invoices.list` filter `unpaid` / `overdue` | live (data); a dedicated `receivables.open_items` op and follow-up levels, letters, e-mails: none |
| Paiements clients | C-15 | `payments.list` / `payments.get` / `payments.record` / `payments.set_status` (`deposited`, `cleared`, `bounced`, `cancelled`; a cancelled cash payment posts a cash reversal) | live |
| Produits / Clients / Fournisseurs | C-17, C-18 | products / items / customers ops; `suppliers.list` | partial (no `suppliers.get / create / update` yet) |
| Factures fournisseurs | C-20, C-21, C-23 | `bills.list` / `bills.get` (`withoutFile`, open amount, payments; filters `unpaid` / `paid` / `overdue` / `without_file`), `bills.propose` (with or without a file), `bills.update`, `bills.attach_file`, `bills.request_check`, `bills.confirm` (PIN), `bills.reject` | live. **Sans pièce** (0075, Ali 2026-11-18): a bill typed by hand may have no file; it shows `withoutFile` until a file is attached; confirming it needs the Checker's approval of its exact content (`check_required` otherwise) |
| Allocation fournisseurs | C-24 | `supplier_payments.allocate`, `supplier_payments.release_allocation` (supplier_payments.record, PIN) | live |
| Montants fournisseurs à régler | C-22 | `payables.aging`; per bill: `bills.list` filter `unpaid` / `overdue` | live |
| Remboursements | C-23 | none | stub |
| Paiements fournisseurs | C-24 | `supplier_payments.list` / `.get` / `.record` / `.set_status` | live |
| Notes de frais | C-25 | expenses tables (0034); no op yet | stub until an op is asked |
| Comptes bancaires | C-26 | manual bank balance only (`bank_balance_entries`) | stub |
| Tableau de bord (journal cards) | C-01 | `cash.registers`, app.cash_position (no op yet); unpaid / overdue figures can come from `invoices.list` totals with the payment filters | partial; an `accounting.dashboard` op and journals: not built |
| Pièces / Écritures comptables, Transferts automatiques, Écritures analytiques | C-30 … C-34 | none (no ledger) | stub / drop |
| Immobilisations | C-35 | none | stub |
| Rapprocher (lettrage), Rapprochement bancaire | C-36, C-38 | payment allocations only | stub (no reconciliation of bank lines) |
| Dates de verrouillage | C-37 | document date guards (`document_date_guards`, 0029) | not mapped (different meaning) |
| Rapports: Bilan, CPC, Flux, Résumé, Grand livre, Balance, Journal, Livre des tiers | C-40 … C-48 | none (no ledger) | stub |
| Rapport de taxes | C-44 | `vat.summary` (accrual + settled) | live (data); "Écriture de clôture": drop |
| Balance âgée clients / fournisseurs | C-49 … | `receivables.aging` / `payables.aging` | live (buckets 1-30 / 31-60 / 61-90 / 90+) |
| Paramètres, Configuration lists | C-60, C-61 … C-77 | VAT rates (`vat.rates`), `me.company.invoiceNumberFormat` / `isOwner`, owner-only `company.set_invoicing_live` and `company.set_invoice_number_format` (PIN) | mostly stub (fiscal positions, journals, accounts, payment terms tables do not exist) |

Not built in A3 (audit list, still open): `invoices.update`, `invoices.aggregate`, `receivables.open_items` /
`payables.open_items`, `accounting.dashboard`, `cash.position`, `vat.save_rate`, `company.set_prices_include_vat`,
`suppliers.get / create / update`, credit-note reason.

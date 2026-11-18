# Comptabilité — what the database backs and what it lacks (2026-11-18)

Screen ids from `replica/odoo-catalogue/comptabilite.md`. Ops = served today (read only, existing tables /
functions, no new rule). Our database is invoice / payment / cash / VAT based: there is **no general
ledger** (no chart of accounts, journals, journal entries or reconciliation). Every screen built on those
is a stub or dropped until Fable writes a ledger data plan.

| Screen | Catalogue | Ops / data | State |
|---|---|---|---|
| Factures clients list / form | C-10, C-11, C-12 | `invoices.list` (totals, groupKey) / `invoices.get` / `invoices.create` / `invoices.post` … | live; "Partiellement réglé / En paiement" badges: from `payments.get` allocations + `receivables.aging` (no per-invoice paid amount op yet) |
| Notes de crédit | C-13 | `invoices.list` filter `credit_notes`, `invoices.get` | live (read); creating / posting credit notes: app.create_credit_note / post_credit_note exist, no op yet |
| Montants clients à régler / relances | C-14, C-16 | `receivables.aging` | live (data); follow-up levels, letters and e-mails: none (stub) |
| Paiements clients | C-15 | `payments.list` / `payments.get` | live (read); recording: app.record_customer_payment exists, no op yet (step-up) |
| Produits / Clients / Fournisseurs | C-17, C-18 | products / items / customers ops; suppliers: no list op yet | partial |
| Factures fournisseurs | C-20, C-21 | `bills.list` / `bills.get` | live (read); confirm / reject: functions exist, no op yet |
| Montants fournisseurs à régler | C-22 | `payables.aging` | live |
| Remboursements | C-23 | none | stub |
| Paiements fournisseurs | C-24 | `supplier_payments.list` / `supplier_payments.get` | live (read) |
| Notes de frais | C-25 | expenses tables (0034); no op yet | stub until an op is asked |
| Comptes bancaires | C-26 | manual bank balance only (`bank_balance_entries`) | stub |
| Tableau de bord (journal cards) | C-01 | `cash.registers`, app.cash_position (no op yet) | partial; journals: stub |
| Pièces / Écritures comptables, Transferts automatiques, Écritures analytiques | C-30 … C-34 | none (no ledger) | stub / drop |
| Immobilisations | C-35 | none | stub |
| Rapprocher (lettrage), Rapprochement bancaire | C-36, C-38 | payment allocations only | stub (no reconciliation of bank lines) |
| Dates de verrouillage | C-37 | document date guards (`document_date_guards`, 0029) | not mapped yet |
| Rapports: Bilan, CPC, Flux, Résumé, Grand livre, Balance, Journal, Livre des tiers | C-40 … C-48 | none (no ledger) | stub |
| Rapport de taxes | C-44 | `vat.summary` (accrual + settled) | live (data); "Écriture de clôture": drop |
| Balance âgée clients / fournisseurs | C-49 … | `receivables.aging` / `payables.aging` | live |
| Paramètres, Configuration lists | C-60, C-61 … C-77 | VAT rates (`vat.rates`), invoice number format | mostly stub (fiscal positions, journals, accounts, payment terms tables do not exist) |

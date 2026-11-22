# Comptabilité — what the database backs and what it lacks (updated 2026-11-18, steps A3: 0074 / 0075 and A3b: 0076)

Screen ids from `replica/odoo-catalogue/comptabilite.md`. Tables below describe the state of 2026-11-18 (before the ledger).

## Update 2026-11-21: the general ledger is built (migrations 0300–0313, branch night-shift/2026-11-20-ledger)

Map: `db/README.md` section "General ledger"; go-live: `docs/deploy/ledger-runbook.md`; design: `docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md`.
The ledger is **off for every company until activated**, and no real company is activated before the accountant signs the chart, D4 and D7.

**Now built** (ops `ledger.*`, 18 read / 21 write, all writes PIN; web screens in `web/src/apps/comptabilite`):
- C-30 … C-34 Pièces / Écritures comptables: general ledger with CGNC chart per company (885 accounts + 4 technical), 7 journals (VT AC BQ CS ST OD AN), entries and lines, append-only, balance guard; automatic posting of invoices, credit notes, marché holdbacks, supplier bills, expenses, payments, cheques, LCN, cash, stock (trigger table in the README); manual entries and reversals. Screens: `plan-comptable`, `journaux`, `pieces`.
- C-40 … C-48 Reports: balance générale, grand livre, journal (legal order), livre des tiers, bilan, CPC (layout [Verify] with the accountant). Screens: `grand-livre`, `balance-generale`, `bilan`, `compte-resultat`.
- C-44 Rapport de taxes: VAT return (encaissement / débit, rates found on the documents, advances, withholding at source, cash ceiling, prorata), relevé des déductions + CSV, declaration with the settlement entry; tabs on `rapport-taxes`. The old `vat.summary` stays.
- C-37 Dates de verrouillage (the accounting meaning): month lock with legal numbering, year close with accrual and à-nouveaux, unlock / reopen (owner). Screen `verrouillage`. Still not the document date guards of 0029.
- C-01 dashboard: journals now exist; "Écarts dans la séquence" is the `number_gaps` check.
- Expenses and cash ops (0312): `expenses.*`, `cash.*` (was a hole: C-25 Notes de frais has an op now).
- Activation with carry-in, dry run, replay, pause / resume; CLI `npm run ledger-activate`.

**Still open / not built:**
- Task 9 pilot dry run on corrected data (the pilot copy has only customer opening invoices; opening balance is one-sided), and the accountant's sign-off ([Verify] register).
- C-35 Immobilisations (no fixed-asset register, no depreciation, no 5-year VAT regularisation); C-33 Transferts automatiques; C-34 Écritures analytiques (only a project tag on lines).
- C-36 / C-38 Rapprochement bancaire: bank lines are not imported; the manual bank balance is only compared with the books (non-blocking check). Lettrage stays payment allocations.
- C-23 Remboursements, C-26 Comptes bancaires (beyond the typed balance), follow-up letters (C-14 / C-16).
- Not encoded: VAT rate changes by date, VAT repayment on destroyed goods, livre d'inventaire, wage posting (payroll), the result allocation after year close (manual entry), XML for Simpl-TVA.
- Web stubs left: account of a bill line without item, expense categories in the activation wizard, quarterly-VAT warning.
- Speed: activation above about 5 000 events runs from the CLI; re-time on the real server.
- Decide: `ledger.view` shows wage totals through `costs.view`; PIN on `bills.reject`.

Original state (kept for the history below): there was **no general ledger** (no chart of accounts, journals, journal entries or reconciliation).
Every screen built on those was a stub or dropped until Fable wrote a ledger data plan.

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

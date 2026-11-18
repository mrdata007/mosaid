# C-00 … C-77 Comptabilité (W3) — what is stub, absent or missing

Built 2026-11-18 on `feature/plan-4b-web` (web/ only). Stub = drawn inert in the replica build only (`VITE_REPLICA=1`);
absent = not in the pilot build. Odoo 17 references (`replica/screens/comptabilite/`, git-ignored).

## Menus (C-00)

Live: Tableau de bord; Clients › Factures clients, Notes de crédit, Paiements, Clients; Fournisseurs › Factures
fournisseurs, Remboursements, Paiements, Fournisseurs; Configuration › Paramètres, Taxes.
Replica-only ("not built" page): Montants à régler (x2), Rapports de relance, Produits (x2), Notes de frais,
Comptes bancaires, the whole Comptabilité menu (no ledger), every Analyse report, every Configuration list but
Taxes. Reason: no ledger / no data (audit `2026-11-18-web-next-ops-audit.md` C-12, C-19 … C-22).
Not built though the data exists (next web step, no new op needed): Balance âgée clients / fournisseurs
(`receivables.aging` / `payables.aging`), Rapport de taxes (`vat.summary`), Analyse des factures
(`invoices.aggregate`), Montants à régler (= `invoices.list` / `bills.list` with `unpaid`, Verdict A3 ruling 5).

## C-01 Tableau de bord (`C-01-dashboard-top.json`)

Stubs: card ⋮ menu, Nouvelle facture, Charger, Nouvelle écriture, Connecter la banque, Nouvelle transaction,
Importer un fichier, "Écarts dans la séquence", the journal e-mail line, the Divers and Point de vente cards, the
chart strips (drawn empty: no per-week figures in `accounting.dashboard`), the search box / pager.
Mosaid: bills card shows "à payer" / "en retard" lines when `supplier_payments.view` (Odoo has only "à valider").
Missing op (if wanted): per-week buckets for the bar chart = `accounting.dashboard` `sales.buckets[6]` /
`bills.buckets[6]` `{ label, centimes }` (app.document_open by due week), read · n.

## C-10 / C-13 Factures clients, Notes de crédit

Stubs: Activités column, selection buttons Enregistrer un paiement / Imprimer (no batch op), Nouveau / Charger
(no free-form invoice: invoices come from orders / delivery notes, Ventes V5), À vérifier / Reversed / date
filters, Kanban / Activity views. "Montant dû" optional column (hidden by default, as Odoo).
Missing field: none (open amount, state, overdue days come from `invoices.list`).

## C-11 invoice form (Ventes FACTURE_FORM, shared)

Live now: Enregistrer un paiement (payments.record + allocation, PIN) when something is owed; Annuler le
lettrage in the gear (payments.release_allocation, PIN). Odoo puts it in the payment line's popover; ours is a
dialog listing the live allocations (FormView totals have no popover).
Stub: the partial-payment alert "Vous avez factures ouvertes…" (needs: the customer's free payments; contract
proposal `payments.list` filter `unallocated` + `partnerId` query field).

## C-15 / C-24 Paiements (`C-15-payment-posted.json`)

Statuses: recorded "Enregistré", deposited "Déposé", cleared "Comptabilisé", bounced "Rejeté", cancelled "Annulé".
Steps Enregistré › Déposé › Comptabilisé (Odoo: Brouillon › Comptabilisé). Buttons = the database's moves
(`statusMoves`), each with a date dialog and the PIN; Allouer when a free amount remains.
Not drawn: Journal column / field (no journals), Remettre en brouillon / Marquer comme envoyé (no op), smart button
Pièce comptable (no ledger), Nouveau (a payment starts from its invoice / bill).
**Missing fields:** `payments.list` / `payments.get` have no printed number (we show `year/number`); payment
allocations in `payments.get` have no `allocationId` (release is done from the document). Proposal:
`displayNumber` (string, nullable) on PaymentRow, `allocationId` on `payments.get.allocations[]` (read, no migration).
Allocation picks open invoices with `invoices.list` (filters posted, invoices, unpaid; search = the customer name,
then the customer id in the page): a homonym customer is filtered out by id, but a list of more than 80 open
invoices of names containing it would be cut. Proposal: `invoices.list` / `bills.list` query field
`partnerId` (exact).

## C-20 / C-23 Factures fournisseurs, Remboursements; C-21 bill form (`C-21-vendor-bill-draft-top.json`)

Mosaid (Ali 2026-11-18): "Sans pièce" pill + filter; banner lines (sans pièce / en attente du Vérificateur /
approuvée par X / "Auto-approuvé · sans pièce scannée (X)" / changed since the check / à compléter); buttons
Demander la vérification, Joindre la pièce (once). Numbers: `year/number` (no printed number on bills).
Stubs: Charger (scan reading = the inbox step S2), Saisie automatique, Date comptable, Référence du paiement,
Compte bancaire destinataire, Journal, smart button Achats N, Écritures comptables / Autres informations tabs.
**Missing fields:** BillRow has no `htCentimes` (HT column not drawn; we never subtract) and no printed number;
`bills.get` has no purchase-order link (smart button). Proposal: `htCentimes` (= total − VAT, server) and
`displayNumber` on BillRow; `purchaseOrderIds[]` on `bills.get` (read, no migration).
Lines: description, quantity, HT, VAT rate, VAT as printed; no item / unit picker yet (BillLine itemId / unitId /
receiptLineId exist: next step W4 with receipts).

## C-18 Fournisseurs

suppliers.list / get / create / update; the customer form's fields and Checker rules; smart buttons Achats N
(inert until W4) and Factures N (opens the bills list searched by name). Card counters / activity clock not on
`suppliers.list` (proposal: `activityState`, `billCount` on the list row as customers.list).

## C-60 Paramètres, C-67 Taxes

Live: Facturation en service and Format du numéro de facture (owner only, PIN), VAT rates read only.
Stubs: every other C-60 box. Taxes = `vat.rates` read only (missing `vat.save_rate`, V8 gaps).

## Not built in W3 (scope)

Checker waiting list (W9); aging reports, VAT report, invoice analysis (data exists, screens not built); bank
balance entry (`cash.set_bank_balance` missing); expenses (stub).

## Gates (2026-11-18, `npm run e2e:replica`: 102 passed)

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % because |
|---|---|---|---|---|
| C-01-dashboard-top | pass | 25.7 % | 33.5 % | control panel: no search box / Favoris facet / pager / gear (not built); systray (b); chart strips empty (no data); journal names are the reference's English ones |
| C-11-invoice-draft-top | pass | 15.8 % | 34 % | unchanged from V5 (V-03 / C-11 reasons) |
| C-15-payment-posted | pass | 22 % | 40.4 % | buttons (Annuler le paiement vs Remettre en brouillon · Marquer comme envoyé), 3 steps vs 2, smart button group (Pièce comptable), bookmark, pager 1 / 80, Virement interne / Compte bancaire fields, our allocations tab; systray (b) |
| C-21-vendor-bill-draft-top | pass | 16.7 % | 42 % | smart button Achats 1 missing, bookmark + pager, gear, Saisie automatique / Date comptable / Journal rows (stubs not drawn), systray (b) |

Gate 3: `e2e/comptabilite.spec.ts` baselines (dashboard, factures-clients, enregistrer-paiement, paiements,
factures-fournisseurs, facture-sans-piece, fournisseurs, parametres; desktop + phone).

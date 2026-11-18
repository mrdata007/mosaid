# A-00 … A-34 Achats (W4) — what is stub, absent or missing

Built 2026-11-18 on `feature/plan-4b-web` (web/ only). Stub = drawn inert in the replica build only (`VITE_REPLICA=1`);
absent = not in the pilot build. Odoo 17 references in `replica/screens/achats/` (git-ignored).

## Menus (A-00)

Live: Commandes › Demandes de prix, Bons de commande, Fournisseurs; Produits › Produits, Variantes de produit;
Analyse › Achats; Configuration › Catégories d'unités de mesure (units.*).
Replica-only ("not built" page / stub list): Paramètres (no purchase setting in the database: approval, lock,
warnings, agreements, receipt reminder, bill control, 3-way match, dropshipping), Listes de prix du fournisseur
(no supplier price list table), Attributs de produits, Catégories de produits (no such tables; the Ventes stubs).
Not in the reference, ours: a Réceptions list / form reached from the order's "Reçu N" (Inventaire is a later step).

## A-01 Demandes de prix (`A-01-rfq-list.json`) — gate 1 pass, gate 2 chrome 11.8 % / whole 10.9 %

KPI header on `purchase_orders.kpis` (list and kanban only, as the reference). A tile sets a filter: À envoyer =
`draft`; En attente / En retard = `to_receive` (the list op has no "waiting" / "late" filter).
Gate 2 over 8 % explained by: (c) no priority star column, no Activités column (activities exist only per
record, no `activityState` on `PurchaseOrderRow`), no Document d'origine (no such column); (b) systray icons
and the reference's onboarding tour pointer (purple droplet); (a) data (numbers, names, dates; "Brouillon" for a
draft: our drafts have no number).
Stubs: selection Créer des factures, Actions › Écriture des charges à payer / Créer des factures fournisseurs.
Not shown: Échéance de commande as "il y a N jours" (we show the order date: no deadline column), filters À
approuver / Avertissements / date sub-menus, group-bys Responsable des achats / Date de la commande.
Missing (contract proposal): `displayNumber` on POs and receipts (`app._doc_display_number('purchase_order', …)`,
today the web prints `2026/0041`); `activityState` on `PurchaseOrderRow`; list filters `waiting` / `late` (same
SQL as the KPI counts) so the tiles filter exactly.

## A-02 Bons de commande

= A-01 list on `sent` + `closed` (implicit filters, no facet), Statut de facturation + Arrivée prévue shown, no
KPI header; "Nouveau" opens a new request (as the reference). Missing: Date de confirmation as its own column
(our orders have one date: the order date, set when confirmed).

## A-03 / A-04 order form

Steps Demande de prix › Envoyé › Bon de commande (+ Verrouillé / Annulé). Our database has ONE order step
(`purchase_orders.send` = "Confirmer la commande": numbered, dated today, no e-mail), so "Envoyé" is never the
current step. Live: Confirmer la commande, Annuler (asked first), Verrouiller (asked first, final), Recevoir les
produits (purchases.draft; post needs purchases.post + PIN), smart buttons Reçu N / Factures fournisseurs N
(opens the draft receipt first, else the first; the first bill). Dropped (audit A-8): Déverrouiller, Marquer
comme brouillon (closed / cancelled are final).
Stubs: Envoyer par email, Imprimer des demandes de prix, Envoyer le bon de commande par email, Créer une
facture (no PO link on `bills.propose`; bills are made in Comptabilité), gear Imprimer / Dupliquer / Supprimer /
Partager, Référence fournisseur, Livrer à, Document d'origine, Incoterm, Conditions de paiement, Position
fiscale, star.
Lines: typed Quantité, UdM, TVA (amount) and Total TTC as the supplier prints them (the PO line stores the line
total and its VAT, as bills: the web never multiplies); Reçu / Facturé are the database's BASE quantities (a
line in another unit than the item's base shows them in the base unit). No Prix unitaire / Taxes tags / Hors
taxes per line, no sections / notes, no "Historique des achats" line icon (the history is in the product gear).
Missing (contract proposal): `purchase_orders.create/update` line input `unitPriceCentimes` + `vatRateBp` with
the total made in SQL (as quotes), `supplierRef` column, PDF kinds `purchase_order` / `rfq` (audit V9-6),
`bills.propose` with `purchaseOrderId` (Créer une facture), `receipts.list` filter `purchaseOrderId` (Reçu N
with several receipts opens one, not a filtered list).

## Receipts (Recevoir les produits, Réception)

`purchase_orders.remaining` -> dialog with the quantity left per line (default = all of it; less = partial) ->
`receipts.draft` (one event id per dialog, the database replays it) -> `receipts.post` (PIN). A refused / cancelled
PIN keeps the draft receipt and says so; "Ouvrir la réception" leads to it. Receipt form: Valider (post, PIN),
Annuler (reason required, PIN; document_linked / insufficient_stock in plain words), draft quantities editable
(`receipts.update`, purchases.manage). Not built: batch / expiry entry, location choice, receipt with a photo.

## A-05 Fournisseurs, A-10 / A-11 Produits

Suppliers = the Comptabilité screens (`suppliers.*`). Products = the Ventes screens (no "Peut être acheté" flag in
the database: every item shows), plus gear "Historique des achats" (`items.purchase_history`, last 20 lines of
sent / closed orders, unit price HT from the database).

## A-20 Analyse des achats

Graph (line by month, Total hors taxes) and pivot (rows = Produit) on `purchase_orders.aggregate`; default facets
Bons de commande + the current month. Stubs: measures # de lignes, Coût moyen, Jours pour confirmer / recevoir,
Poids, Qté à facturer / commandée / facturée / reçue (the op has orderedQty / receivedQty as decimals; the
pivot measure menu takes money and counts only), Volume; group-bys Pays, Responsable, Catégorie; Comparaison.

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

## A-01 Demandes de prix (`A-01-rfq-list.json`) — gate 1 pass, gate 2 chrome 11.2 % / whole 10.4 % (A3d; was 11.8 / 10.9)

KPI header on `purchase_orders.kpis` (list and kanban only, as the reference). A tile sets a filter: À envoyer =
`draft`, En attente = `waiting`, En retard = `late` (A3d: the KPI counts' SQL, so the list shows exactly the
tile's count; both also in Filtres). Numbers = the database's `displayNumber` (BCF-YYYY-NNNN; "Brouillon" for a
draft: a request is numbered at confirmation). Activités = the row's clock (`activityState`), list and kanban.
Gate 2 over 8 % explained by: (c) no priority star column, no Document d'origine (no such column); (b) systray
icons and the reference's onboarding tour pointer (purple droplet); (a) data (numbers, names, dates).
Stubs: selection Créer des factures, Actions › Écriture des charges à payer / Créer des factures fournisseurs
(several orders at once: one bill per order is live on the form, A-03).
Not shown: Échéance de commande as "il y a N jours" (we show the order date: no deadline column), filters À
approuver / Avertissements / date sub-menus, group-bys Responsable des achats / Date de la commande.

## A-02 Bons de commande

= A-01 list on `sent` + `closed` (implicit filters, no facet), Statut de facturation + Arrivée prévue shown, no
KPI header; "Nouveau" opens a new request (as the reference). Missing: Date de confirmation as its own column
(our orders have one date: the order date, set when confirmed).

## A-03 / A-04 order form

Steps Demande de prix › Envoyé › Bon de commande (+ Verrouillé / Annulé). Our database has ONE order step
(`purchase_orders.send` = "Confirmer la commande": numbered, dated today, no e-mail), so "Envoyé" is never the
current step. Live: Confirmer la commande, Annuler (asked first), Verrouiller (asked first, final), Recevoir les
produits (purchases.draft; post needs purchases.post + PIN), smart buttons Reçu N (one receipt: it opens; several:
the Réceptions list filtered on the order, `receipts.list` purchaseOrderId, `?po=<id>`, with the way back to all) /
Factures fournisseurs N (the first bill). A3d: Créer une facture (sent or closed, while something received is not
billed: `bills.propose` with purchaseOrderId, no line / amount sent, made "sans pièce", then the bill opens in
Comptabilité; empty_document / invalid_transition in plain words; one event id per order by the money rule),
Imprimer des demandes de prix (rfq PDF, draft), Aperçu (purchase_order: the order as the supplier reads it, server
figures, Télécharger / Imprimer the server PDF), gear Imprimer : Bon de commande / Demande de prix (the server
PDFs), Référence fournisseur (field on a draft, saved with it; gear dialog on a sent order:
`purchase_orders.set_supplier_ref`). Dropped (audit A-8): Déverrouiller, Marquer comme brouillon (closed /
cancelled are final).
Stubs: Envoyer par email, Envoyer le bon de commande par email, gear Dupliquer / Supprimer / Partager, Livrer à,
Document d'origine, Incoterm, Conditions de paiement, Position fiscale, star.
Lines as Odoo (A3d, 0099): Produit, Description (the item name: our lines have no description of their own),
Quantité, Reçu, Facturé, UdM, Prix unitaire, Taxes (the company's active rates), Sous-total (HT). The web sends
the unit price and the rate only; Sous-total and the totals are the database's (app._line_amounts), shown once
saved ("non enregistré" while edited). Prix unitaire is HT or TTC as the order's `pricesIncludeVat` (shown in
Autres informations › Prix unitaires). An older line typed as printed (`priceSource` typed_total: TTC / VAT, no
unit price) is shown read only with a note in Description, its Sous-total from the server, and sent back as
stored (deprecated input, until the database's typed-line switch flips); it can be removed. Reçu / Facturé are
the database's BASE quantities. No sections / notes, no "Historique des achats" line icon (product gear).

## Receipts (Recevoir les produits, Réception)

`purchase_orders.remaining` -> dialog with the quantity left per line (default = all of it; less = partial) ->
`receipts.draft` (one event id per dialog, the database replays it) -> `receipts.post` (PIN). A refused / cancelled
PIN keeps the draft receipt and says so; "Ouvrir la réception" leads to it. Receipt form: Valider (post, PIN),
Annuler (reason required, PIN; document_linked / insufficient_stock in plain words), draft quantities editable
(`receipts.update`, purchases.manage). Numbers = the database's `displayNumber` (BRF-YYYY-NNNN; "Brouillon" for a
draft). Not built: batch / expiry entry, location choice, receipt with a photo.

## A-05 Fournisseurs, A-10 / A-11 Produits

Suppliers = the Comptabilité screens (`suppliers.*`). Products = the Ventes screens (no "Peut être acheté" flag in
the database: every item shows), plus gear "Historique des achats" (`items.purchase_history`, last 20 lines of
sent / closed orders, unit price HT from the database). Missing (contract proposal): `displayNumber` on
`items.purchase_history` rows (the dialog still prints year / number as `2026/0044`; the web never builds a BCF
number).

## A-20 Analyse des achats

Graph (line by month, Total hors taxes) and pivot (rows = Produit) on `purchase_orders.aggregate`; default facets
Bons de commande + the current month. Stubs: measures # de lignes, Coût moyen, Jours pour confirmer / recevoir,
Poids, Qté à facturer / commandée / facturée / reçue (the op has orderedQty / receivedQty as decimals; the
pivot measure menu takes money and counts only), Volume; group-bys Pays, Responsable, Catégorie; Comparaison.

# Recon map: Odoo (web) — MON ATELIER instance

Scope: all 32 installed apps listed; detailed on the apps a Moroccan workshop actually uses (Ventes, Achats, Inventaire, Fabrication, Comptabilité, Employés/Paie, Notes de frais, Qualité, Code-barres, Point de vente, Tableaux de bord).
For: Ali's own ERP (Moussaid) — take Odoo's **structure** (which screens, which fields, which steps), rebuild it **our way**: picture-first, usable without reading (design §0). Not Odoo's code, logo, copy or look.
Date: 2026-11-17
Account: Ali's own company account `mon-atelier1.odoo.com`, read in his Chrome at human pace with him present. No source code, no network capture, nothing changed in Odoo.
Terms checked: Odoo Enterprise Subscription Agreement (v13, 2026-09-24) + Enterprise licence — no clause found against studying or building a competing product; only redistribution of Odoo's software is forbidden (read partly via summary; not legal advice).

## Sources

| # | source | URL | notes |
| --- | --- | --- | --- |
| 1 | Ali's own Odoo account | https://mon-atelier1.odoo.com/web | 32 apps, menus of each, 6 reference screens |
| 2 | Odoo Enterprise agreement | https://www.odoo.com/documentation/20.0/legal/terms/enterprise.html | terms check |
| 3 | Odoo licences | https://www.odoo.com/documentation/20.0/legal/licenses.html | terms check |
| 4 | Odoo public documentation (to read per module when building) | https://www.odoo.com/documentation/ | not read yet |

## What the account shows about real use (most important finding)

| app | real data | what it tells us |
| --- | --- | --- |
| Ventes | 308 quotes; recent orders to public buyers (provinces, régions) and companies | quotes → orders are used daily |
| Achats | 4 032 price requests; 47 to send, 47 late; avg order 19 165 DH | buying is heavy and often late |
| Comptabilité | 190 unpaid customer invoices = 23.6 M DH (all overdue); 17 supplier bills waiting; "gaps in sequence" warning | **cash collection is the pain**; invoice numbering already has gaps in Odoo |
| Inventaire | **2 889 receipts "to process", 2 888 late**; 105 deliveries to process | **nobody records stock in Odoo** — the typing burden our photo/tap flow removes |
| Fabrication | empty | production is not recorded at all (the original ERP pain) |
| CRM, Recrutement, Signature, Rendez-vous | empty | not used |

## Core loop

Quote → order → (delivery) → invoice → get paid, with purchases → receipts → supplier bills on the other side. Stock and production exist but are not used because they demand typing.

## Screens (reference shots in `screens/`, never shipped, git-ignored)

| ID | screen | route | purpose | key components | states seen |
| --- | --- | --- | --- | --- | --- |
| S01 | Ventes › Devis list | Ventes app | all quotes/orders | top app menu, search with filter chip, view switcher (list/kanban/calendar/pivot/graph/activity), list with number, date, client, salesperson, total, status pill | filled |
| S02 | Inventaire › Aperçu du stock | Inventaire app | one card per operation type × warehouse | cards: "N à traiter" button, late count, backorders | filled (2 warehouses: MON ATELIER, ENTREPOT AGHROUD) |
| S03 | Comptabilité › Tableau de bord | Comptabilité app | journals as cards | Customer Invoices (to validate / unpaid / late + aging bar chart), Vendor Bills (upload/email), Bank (connect, import file), Cash, POS | filled |
| S04 | Achats › Demandes de prix | Achats app | RFQs + KPI header | KPI tiles (to send, waiting, late; avg order value; lead time; bought last 7 days), list with supplier, buyer, deadline (red when late), total, status | filled |
| S05 | Ventes › Devis S00974 (form) | click a row | one order | action bar (Create invoice, Pro-forma, Email, Preview, Cancel), status stepper (Devis → Envoyé → Bon de commande), smart button "Livraison 1", client block with ICE, lines tab (product, description, qty, delivered, invoiced, UoM, packaging, unit price, taxes, HT), totals HT/TVA/TTC, chatter (messages, notes, WhatsApp, activities, history) | filled |
| S06 | Fabrication › Ordres de fabrication | Fabrication app | MOs | empty state with illustration + one-line explanation, sample rows behind | empty |

## Menus per app (structure to take)

**Ventes** — Commandes: Devis, Commandes, Équipes commerciales, Clients · À facturer: Commandes à facturer, Ventes incitatives · Produits: Produits, Variantes · Analyse: Ventes, Vendeurs, Produits, Clients · Configuration: Paramètres, Équipes, Modes d'expédition, Étiquettes, Attributs, Catégories de produits, Fournisseurs/Modes de paiement, Unités de mesure, Plans d'activité.
**Achats** — Commandes: Demandes de prix, Bons de commande, Fournisseurs · Produits · Analyse: Achats · Configuration: Paramètres, Listes de prix fournisseur, Attributs, Catégories, UdM.
**Inventaire** — Vue d'ensemble · Opérations: Réceptions, Livraisons, Interne, Fabrications; Ajustements de stock, Rebut; Réassort · Produits · Analyse: Stock, Emplacements, Historique des déplacements, Vieillissement, Performance · Configuration: Entrepôts, Emplacements, Types d'opérations, Stratégies de rangement, Catégories, Attributs, Conditionnements, Règles de réassort, UdM, Modes d'expédition.
**Fabrication** — Opérations: Ordres de fabrication, Ordres de déconstruction, Rebut · Produits: Produits, Variantes, Nomenclatures · Analyse de la production · Paramètres.
**Comptabilité** — Clients: Factures, Notes de crédit, Montants à régler, Paiements, Relances, Produits, Clients · Fournisseurs: Factures, Remboursements, Montants à régler, Paiements, Notes de frais, Comptes bancaires, Fournisseurs · Comptabilité: Journaux, Pièces, Écritures, Transferts automatiques, Analytique, Immobilisations, Rapprocher, Dates de verrouillage · Analyse: Bilan, Compte de résultat, Flux de trésorerie, Résumé, Rapport de taxes, Grand livre, Balance, Journal, (more) · Configuration: Conditions de paiement, Niveaux de relance, Incoterms, Banques, Modèles de réconciliation, Plan comptable, Taxes, Journaux, Devises, Positions fiscales, Modèles d'actif, Analytique.
**Employés** — Employés, Organigramme, Contrats · Configuration: Départements, Lieux de travail, Raisons du départ, Postes, Types d'emploi, Horaires, Plans d'intégration, Badges/Défis.
**Paie** — (dashboard, payslips, structures, rules, salary adjustment types — partly truncated in reading).
**Notes de frais** — Mes notes de frais, Mes rapports · Analyse · Catégories.
**Qualité** — Points de contrôle, Contrôles qualité, Alertes qualité · Produits · Analyse · Équipes qualité.
**Point de vente** — Commandes, Sessions, Paiements, Imprimantes de préparation, Clients · Produits, Combos · Analyse: Commandes, Détails, Rapport de session.
**Others installed:** Discussion, Calendrier, To-do, Rendez-vous, Connaissances, Contacts, CRM, Tableaux de bord, Documents, Projet, Feuilles de temps, Planning, Assistance (tickets, SLA), Sondages, Code-barres, Signature, Présences (kiosk), Recrutement, Congés, WhatsApp, IoT, Paramètres.

## Flows

```
F01 Quote to cash
    S01 Devis list -> New -> S05 form (client, lines, taxes) -> Envoyer -> Confirmer (Bon de commande)
    -> Livraison (Inventaire) -> Créer une facture -> Comptabilité: valider -> Paiement -> Rapprocher
    happy path clicks: ~15-20 + typing every line
    edge: partial delivery, partial invoice, unpaid/late (190 here), pro-forma, credit note

F02 Purchase to pay
    S04 Demandes de prix -> New -> lines -> Envoyer -> Confirmer -> Réception (Inventaire, 2 888 never processed)
    -> Facture fournisseur (upload/email, 17 waiting) -> Paiement
    edge: late RFQs (47), receipt never validated, bill vs receipt mismatch

F03 Make (unused today)
    Nomenclature (BoM) -> Ordre de fabrication -> consume components -> produce -> stock
    edge: everything typed by hand — why nobody uses it

F04 Cash follow-up
    S03 dashboard -> Factures en retard -> Relances -> Paiement -> Rapprocher banque (connect / import file)
```

## Components (Odoo patterns worth taking — our look will differ)

| component | what it does | our version |
| --- | --- | --- |
| App home grid | one tile per app | home = big picture tiles per role |
| Top app menu with dropdown sections + headers | navigation | role-based, fewer sections, icons |
| Search bar with filter chips + group-by | find records | spoken/picture filters, few presets |
| View switcher (list/kanban/calendar/pivot/graph) | same data, many views | 1–2 views per screen max |
| Operation cards with "N à traiter" + late count (S02, S03) | to-do per area | **our dashboard tiles** (colour + number + speaker) |
| KPI header on lists (S04) | quick numbers | tiles on top of lists |
| Status stepper (Devis → Envoyé → Bon de commande) | document lifecycle | coloured steps with pictures |
| Smart buttons ("Livraison 1") | jump to linked records | project history links |
| Lines editor (product, qty, delivered, invoiced, UoM, price, tax, HT) | order lines | picture catalogue + number pad |
| Chatter (messages, notes, activities, history, WhatsApp) | collaboration + audit | audit trail exists; chatter later |
| Empty state with illustration + one-line help (S06) | guidance | same idea, spoken |

## Inferred data model (only what our DB doesn't already have)

Already in our DB (Plans 2–3): companies, roles/permissions, items, units, locations, batches, stock moves, production runs, projects, partners (ICE), purchase orders, receipts, supplier invoices, quotes, sales orders, delivery notes, invoices, credit notes, payments, cash, expenses, VAT summaries.

```
Warehouse        name, code, address — evidence S02 (2 warehouses); confidence high   [we have locations, not multi-warehouse]
OperationType    receipt/delivery/internal/manufacturing per warehouse — S02; high
SalesTeam        name, members — Ventes menu; high
Pricelist (supplier/customer) — Achats config; high
PaymentTerm      e.g. 30 days end of month — Comptabilité config; high   [we store terms as text]
FollowupLevel    reminder steps for late invoices — "Rapports de relance"; high
Journal / Account / AnalyticAccount — full accounting; high   [out of scope: accountant does it]
Asset            fixed assets — "Immobilisations"; high   [out of scope]
QualityPoint/Check/Alert — Qualité; high
Packaging        product packaging qty — S05 columns; medium
Activity         scheduled to-dos on any record — S01/S05 activity column; high
```

## Feature matrix

See `features.csv`. Column `clone` = what our ERP has today (`db` = built in the database, no screen yet; `no` = not built). Must: 29, should: 19, could: 14, skip: 9. Of the 29 must-haves, our ERP already has 22 in the database, 3 partly, 4 not yet (bank import, payroll, picture-first screens, Darija voice — all already planned).

## Out of scope (cannot or should not be cloned)

- Odoo's code, logo, wording, colours and illustrations.
- Full general ledger, balance sheet, P&L, assets (your outside accountant does it — design non-goal).
- Odoo's app store / integrations network, IoT hardware, Odoo Online hosting.
- WhatsApp Business API integration (later; Meta approval).
- Your company's data in Odoo (we may later offer an **import** from Odoo exports — your choice).

## Size

Screens ~120 across all apps (we take ~35 for the pilot), flows 4 core, entities ~10 new beyond our DB.
Hard parts: (1) making order lines/receipts usable without typing (photos, taps, catalogue); (2) bank reconciliation (statement import — next plan); (3) payroll (Plan D).
Size for our pilot slice: **L** (already planned as Plan 4 + bank/export plans).

## Next step

Not `/replica-architect` as-is — our architecture already exists (Plans 2–4). Use this map to (a) adjust Plan 4 screens (take Odoo's structure, picture-first), (b) add the 6 gaps in `features.csv` marked `should` that we don't have (multi-warehouse, payment terms table, reminders, packaging, activities, sales teams), (c) consider an **Odoo import** to bring your 308 quotes, suppliers, products and unpaid invoices across.

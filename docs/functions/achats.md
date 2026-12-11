# Achats
> Function test 2026-12-11 · commit tested: 8af909836 (origin/main) · table rows: ✅ 8 · ❌ 0 · ⚠️ 1 · — 12 (« — » = replica-only entries, or not reached in this run).
> Data: one company with 45 customers, 42 suppliers, 65 products (8 with lots, services, 2 warehouses), 70 invoices over 6 months (up to 1 234 567,89 DH), 28 purchase orders, 20 receipts, 16 supplier bills; real API + real (PGlite) database + production web build. Ledger entries (« écritures ») are not active in that company, so no accounting entry was read; VAT report, balances and PDFs were read.

## Résultats par écran (hors tableaux)
- **Réceptions (hidden action) / Fournisseurs / Produits / Variantes / Analyse**: ✅ all open with data (28 orders, 20 receipts, 43 suppliers, 66 products); not clicked further.
- **Produits › Historique des achats**: ✅ dialog opens (« Historique des achats · produit »), Fermer works.
- **Catégories d’unités de mesure › Nouveau**: ✅ unit « Palette » created.
- **Arabic desktop (achats role) and phone 390x844**: ✅ 7 Achats routes, automatic scan clean (no overflow, digits, raw keys).
Source: `origin/main` (web/src/apps/achats, registry.ts, i18n/fr/achats.json), read 2026-12-11. Labels are the exact French of the app. App needs purchases.view (every action also needs it).

Menu (live, in this order): **Commandes** ▸ Demandes de prix / Bons de commande / Fournisseurs — **Produits** ▸ Produits / Variantes de produit — **Analyse** ▸ Achats — **Configuration** ▸ [Paramètres: replica only] / [Tarifs fournisseurs: replica only] / Produits ▸ [Attributs de produits, Catégories de produits: replica only] / Unités de mesure ▸ **Catégories d'unités de mesure**.
There is also a hidden action **Réceptions** (route /a/achats/receptions) with no menu entry: it is reached from the order's smart button « Réceptions N » and from the button « Ouvrir la réception ».

PIN note: since the 2026-12-04 PIN reduction, receipts and orders no longer ask a PIN (older code comments still say "PIN").

## Generic behaviours of list and record screens
Same as in the Comptabilité file: search bar, Filtres / Regrouper par / Favoris, pager, optional columns, gear menu with **Exporter** (and **Importer** where the list has an import target), selection bar, record sheet with status bar, Enregistrer / Annuler les modifications, record pager, smart buttons, gear ⚙, chatter (Envoyer un message, Note, Activités, abonnés).

---

## Demandes de prix — requests for quotation  (route /a/achats/demandes)  needs purchases.view
Views (switcher « Changer de vue »): liste (default), kanban, tableau croisé dynamique (pivot), graphique, calendrier, activité.
**Header « Tableau de bord des achats »** (only on this list and its kanban): two rows of tiles **Toutes les demandes de prix** and **Mes demandes de prix**, each with **À envoyer** (drafts), **En attente**, **En retard** (counts from the server; a click sets the list filter, a second click clears it); button **Voir les chiffres / Masquer les chiffres** reveals **Valeur moyenne d'une commande**, **Achats des 7 derniers jours**, **Délai d'approvisionnement** (N jours), **Demandes de prix envoyées ces 7 derniers jours**. Null figures show « — ».
List: columns Référence (« Brouillon » before numbering; printed number BCF-AAAA-NNNN), Fournisseur, Acheteur, Échéance de commande (date), Activités (clock), Hors taxes (hidden), Total, Statut de la réception (hidden), Statut (Demande de prix / Bon de commande / Verrouillé / Annulé), Statut de facturation (hidden). Filters: Mes achats · Demandes de prix / Bons de commande / Verrouillé / Annulé · À recevoir / À facturer · En attente / En retard. Group by Fournisseur, Statut. Search Fournisseur, Référence. Sort date desc, 80 per page, footer sums.
Buttons on the list: **Nouveau** (purchases.manage) opens a new empty request; selection bar **Créer des factures** and gear entries **Écriture des charges à payer**, **Créer des factures fournisseurs** are replica only (stubs). Gear Exporter. The other views: pivot/graphique (Mesures: Montant hors taxes, TVA, Total, Nombre; rows/groups Fournisseur, Statut, Mois de la commande, Année de la commande, Produit; « Montant hors taxes » etc., « Télécharger en Excel (.xlsx) », « Inverser les axes »), calendrier (day/week/month/year, one entry « fournisseur · numéro » per order date), kanban (card = supplier, amount, number + date, activity, status badge), activité (« Planifier une activité »).

## Bons de commande — purchase orders  (route /a/achats/bons)  needs purchases.view
Same list family as above without the KPI header: default shows confirmed orders only (Bon de commande + Verrouillé). Columns: Référence, Date de confirmation, Fournisseur, Acheteur, Activités, Hors taxes (hidden), Total, Statut de la réception (hidden), Statut de facturation, Arrivée prévue. Filters: Mes commandes · À recevoir · À facturer. **Nouveau** (purchases.manage) starts a new request for quotation (/a/achats/demandes/new). Same selection/gear stubs.

### Record: Demande de prix / Bon de commande — states: Demande de prix → Envoyée → Bon de commande (→ Verrouillé, → Annulé)
Real states in the database: draft = « Demande de prix », sent = « Bon de commande » (numbered on confirmation), closed = « Verrouillé » (padlock badge, final), cancelled = « Annulé ». Title label « Demande de prix » or « Bon de commande », star (stub). Fields: Fournisseur (required, chosen once; link opens the supplier), Référence fournisseur (editable on a draft), Date de confirmation (once confirmed), Arrivée prévue (date, editable on draft), Livrer à (replica only). Tab **Produits**: lines Produit, Description, Quantité, Reçu (« · Reçu en trop +N » in orange), Facturé, Unité, Prix unitaire, TVA, Sous-total; « Ajouter un produit »; « Ajouter une section / une note / Catalogue » replica only; older lines typed as printed are read only. Totals Montant hors taxes / TVA / Total TTC are the server's. Tab **Autres informations**: Acheteur, Prix unitaires (HT / TTC), Statut de la réception, Statut de facturation (Réception sans objet (prestation) / Pas reçu / Partiellement reçu / Entièrement reçu; Rien à facturer / À facturer / Entièrement facturé); Document d'origine, Incoterm, Conditions de paiement, Régime fiscal replica only. A new order can be prefilled from Inventaire › Réassort › Commander (supplier + items to buy).
| Button / link (FR label) | When visible (state, permission) | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Enregistrer | draft, purchases.manage | `purchase_orders.create` / `.update` (supplier, reference, expected date, lines: price and VAT rate only; amounts computed by the server) | saved draft | ✅ draft saved; server totals 1 000,00 HT + 200,00 TVA = 1 200,00 TTC |
| Envoyer par e-mail | draft, new record | replica only (stub: no e-mail is sent) | — | — not in live |
| Imprimer la demande de prix | draft (primary) and gear | opens the server's request-for-quote PDF (quantities and dates, no prices) | PDF | ⚠️ opens a PDF in a new tab (/v1/files/...); this PDF was not read |
| Confirmer la commande | draft, purchases.manage | `purchase_orders.send`: numbers the order (BCF-AAAA-NNNN), state Bon de commande; no e-mail. Refused if no line or a retired VAT rate (7 %/14 %) | state Bon de commande | ✅ numbered BCF-2026-00xx, state Bon de commande |
| Aperçu | any state except new | in-app preview of the document as the supplier would read it (« Retour en mode édition », Télécharger, Imprimer; server PDF) | preview | ✅ preview opens |
| Annuler | draft or sent, purchases.manage | confirm « Annuler la commande » (« Les réceptions déjà validées sont conservées ») `purchase_orders.cancel` | state Annulé | — not tested: not reached in this run |
| Recevoir les produits (primary) | state Bon de commande, not fully received, at least one item line, purchases.draft or purchases.manage | opens dialog **Recevoir les produits** | creates a receipt | ✅ partial 4 of 10: remaining 6, stock +4; 9 asks « Quantité supérieure à la commande »; Corriger then 6: stock +10 in all |
| Envoyer le bon de commande par e-mail | state Bon de commande | replica only (stub) | — | — not in live |
| Créer une facture | state Bon de commande or Verrouillé with « À facturer », purchases.draft | confirm dialog **Créer une facture** « pour ce qui a été reçu et pas encore facturé »; creates a supplier bill without file (`bills.propose` from the order, amounts from the server). Refusal « Rien à facturer » | opens Comptabilité › Factures fournisseurs / the new bill | ✅ bill without file 1 200,00 TTC / 200,00 TVA = the order |
| Verrouiller | state Bon de commande, purchases.manage | confirm « Verrouiller la commande » (« Plus rien ne sera attendu… définitive ») `purchase_orders.close` | state Verrouillé | ✅ state Verrouillé |
| Gear ⚙ › Imprimer le bon de commande | always | server PDF | PDF | ✅ PDF read: BCF number, supplier ICE, lines |
| Gear › Imprimer la demande de prix | always | server PDF | PDF | — not tested: not reached in this run |
| Gear › Référence fournisseur | state Bon de commande, purchases.manage | dialog (100 characters max, Enregistrer) `purchase_orders.set_supplier_ref` | same record | — not tested: not reached in this run |
| Gear › Dupliquer, Supprimer, Partager | always | replica only (stubs) | — | — not in live |
| Smart button Réceptions N | order not draft or has receipts | one receipt: opens it; several: receipts list filtered on this order (/a/achats/receptions?po=…); inert when none yet | Achats › Réceptions | ✅ shows « Réceptions N » |
| Smart button Factures fournisseurs N | bills exist, purchases.view | one bill: opens it; several: supplier's bills list | Comptabilité › Factures fournisseurs | — not tested: not reached in this run |
| Link on Fournisseur | | opens the supplier | Achats / Comptabilité › Fournisseurs | — not tested: not reached in this run |
| Line trash / Reçu en trop | draft | remove a line | — | — not tested: not reached in this run |

Dialogs:
- **Recevoir les produits**: intro « Commande {n} · {fournisseur}. Saisissez la quantité arrivée (si elle est inférieure au reste, la réception est partielle). », table Produit / Reste à recevoir / Quantité reçue (and Lot / Péremption for lot-tracked items, destination store chooser for purchases.manage), message « Tout est déjà reçu sur cette commande. ». Buttons **Valider la réception** (purchases.post; `receipts.draft` then `receipts.post`: stock enters the chosen/default store), **Enregistrer en brouillon** (keeps a draft receipt, opens it later), **Ouvrir la réception**, **Fermer**. Extra questions: an expired lot asks to click Valider again; receiving more than what is left asks « Quantité supérieure à la commande » with **Corriger** / **Recevoir quand même** (`confirmOver`). A partial receipt leaves the order « Partiellement reçu ».
- **Créer une facture**, **Référence fournisseur**: as above.

## Réceptions (hidden action)  (route /a/achats/receptions)  needs purchases.view
List « Réceptions »: columns Référence, Fournisseur, Date, Référence fournisseur, Statut (Brouillon / Validé / Annulé); filters Brouillon, Validé, Annulé, À vérifier; group by Fournisseur / Statut; search Référence, Fournisseur, Référence fournisseur; banner « Réceptions de la commande {n}. » with **Ouvrir la commande** and **Toutes les réceptions** when filtered. No Nouveau (a receipt starts from its order).
### Record: Réception — states Brouillon → Validé (→ Annulé)
The Inventaire receipt sheet with Achats buttons. Header: « Réception de » (supplier), Type d'opération (« Réceptions »), Emplacement de destination (editable on a draft), Date prévue / Date effective, Référence fournisseur. Lines: Produit, Quantité, Montant TTC and TVA (need costs.view), Lot and Péremption (jj/mm/aaaa) for lot-tracked items, Unité; camera « Scanner la réception ». Banners: « Quantité supérieure au reste à recevoir… », « À vérifier : cette réception a été saisie depuis un téléphone ou une photo ».
| Button | When | What it does | Goes to | Test |
|---|---|---|---|---|
| Valider (primary) | Brouillon, purchases.post | `receipts.post`: stock in, order lines marked received; refusals named by line (missing lot, supplier, price for a line without order, over-receipt: dialog « Quantité supérieure à la commande » Corriger / Recevoir quand même) | state Validé | — not tested: not reached in this run |
| Annuler | Brouillon or Validé, purchases.post | dialog **Annuler la réception** with mandatory Motif; a posted receipt takes its quantities back out of stock (refused if stock no longer there or a confirmed supplier bill is linked) | state Annulé | — not tested: not reached in this run |
| Smart button Bon de commande | receipt from an order | opens the order | Bons de commande | — not tested: not reached in this run |

## Fournisseurs  (route /a/achats/fournisseurs)  needs partners.view + purchases.view
The same screen as Comptabilité › Fournisseurs (kanban by default, liste; same form incl. attestation de régularité fiscale; smart buttons « Achats N » and « Factures N »). See comptabilite.md.

## Produits  (route /a/achats/produits)  and Variantes de produit  (/a/achats/variantes)  needs purchases.view
The Ventes product screens (same items): kanban (default) and liste (activité exists only in the replica), filter **Archivé**, group by « Unité de mesure », search « Nom, référence ou code-barres », columns Nom du produit, Référence interne, Prix de vente, Coût, En stock, Unité. **Nouveau** (catalog.edit); Importer (items). Product form = Ventes product form (Nom du produit, checkboxes Peut être vendu / acheté / note de frais, tabs Informations générales, Vente, Inventaire (Disponible, Quantité minimale, Suivi par lots), Stock par emplacement, others replica only; price/cost need sale_prices.view / costs.view) with the extra gear entry **Historique des achats** first (purchases.view): dialog « Historique des achats · {produit} » listing the last 20 order lines (Date, Commande (link to the order), Fournisseur, Quantité, Prix unitaire HT) and a **Fermer** button. Gear also **Archiver / Désarchiver** (catalog.edit); « Réapprovisionner » and « Imprimer les étiquettes » are replica only. Variantes: liste/kanban of variants, same form.

## Achats — analyse  (route /a/achats/analyse)  needs purchases.view
Graphique (default, line by month, « Total hors taxes ») and Tableau croisé dynamique. Search facets: **Demandes de prix**, **Bons de commande** (default), **Date de la commande** (default: current month; options per month/quarter/year); group by Fournisseur, Produit, Statut, Mois de la commande (Pays, Acheteur, Catégorie de produits are replica only); measures live: Total, Total hors taxes, Nombre (others replica only); chart types barres / linéaire / circulaire, Empilé, Décroissant / Croissant; pivot « Mesures », « Inverser les axes », « Tout déplier », « Télécharger en Excel (.xlsx) », « Insérer dans une feuille de calcul » (replica only).

## Catégories d'unités de mesure  (route /a/achats/categories-udm)  needs purchases.view
List of units (column « Unité de mesure », « Catégorie » replica only) with search by unit; **Nouveau** (catalog.edit) and row form to create / rename a unit (field « Unité de mesure », e.g. Unité, m², kg; `units.save`). Same screen as Ventes and Inventaire.

Replica-only (never shown in the real app): Paramètres, Tarifs fournisseurs, Attributs de produits, Catégories de produits.

---

## Flows
- Standard purchase: `Réassort (Inventaire) --Commander--> Demande de prix (Brouillon, prefilled) --Confirmer la commande--> Bon de commande --Recevoir les produits--> Réception (Valider) --> stock in; --Créer une facture--> Comptabilité › Facture fournisseur (sans pièce) --Joindre la pièce / Demander la vérification--> --Confirmer--> --Enregistrer un paiement--> Paiement fournisseur`.
- Partial receipt: `Bon de commande --Recevoir (qty < reste)--> Réception Validée, commande « Partiellement reçu » --Recevoir--> « Entièrement reçu »`.
- Close: `Bon de commande --Verrouiller--> Verrouillé (final)`; or `--Annuler--> Annulé`.
- Receipt problems: `Réception Validée --Annuler (motif)--> stock retiré`; `Inventaire › Réceptions --Retourner au fournisseur--> Retour fournisseur`.
- Cross-module jumps: Fournisseur smart buttons → Comptabilité; « Créer une facture » → Comptabilité › Factures fournisseurs; « Reçu N » → Achats Réceptions → (Réception) Inventaire sheet; Produit gear « Historique des achats » → order links; Inventaire › Réassort › Commander → new Demande de prix here.

Unresolved: none significant; « Écriture des charges à payer » and bulk « Créer des factures » exist only as inert replica entries (no server operation).

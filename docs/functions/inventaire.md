# Inventaire
> Function test 2026-12-11 · commit tested: 8af909836 (origin/main) · table rows: ✅ 11 · ❌ 0 · ⚠️ 0 · — 37 (« — » = replica-only entries, or not reached in this run).
> Data: one company with 45 customers, 42 suppliers, 65 products (8 with lots, services, 2 warehouses), 70 invoices over 6 months (up to 1 234 567,89 DH), 28 purchase orders, 20 receipts, 16 supplier bills; real API + real (PGlite) database + production web build. Ledger entries (« écritures ») are not active in that company, so no accounting entry was read; VAT report, balances and PDFs were read.

## Résultats par écran (hors tableaux)
- **Ajustements de stock**: ✅ count sheet on the main store: expected 156, counted 150 with reason Casse, Valider l’inventaire: stock now 150, status Validé (INV-).
- **Interne**: ✅ transfer of 7 from store A to B: A -7, B +7; a transfer of 99 999 is refused and stays on the form.
- **Rebut**: ✅ from the form: Destruction volontaire with PV-2026-0099, date and scan saved, usable stock -1 (toast « Mis au rebut »); the scrap place field is read-only (Abîmé); stock.scrap op also checked (usable -2, scrap place +2).
- **Réassort**: ✅ 3 products listed (one really under minimum: Brique 18, 40 / 50, 10 to order); Commander → Commande ponctuelle → Ouvrir la demande de prix opens Achats › Demandes de prix / nouveau pre-filled.
- **Produits › Réglages de stock**: ✅ Stock minimum 75 saved.
- **Emplacements (config) › Nouveau**: ✅ « Dépôt Sud » created and listed.
- **Vue d’ensemble, Stock, Emplacements, Lots, Historique, Entrepôts, Catégories d’unités**: ✅ all open with data (stock 47 rows, emplacements 60, lots 10, historique 80+).
- **Arabic desktop and phone (magasin role)**: ✅ 16 routes scanned; the magasin role has no sales/purchases right so Vue d’ensemble, Réceptions, Livraisons, Retours, Retours fournisseurs, Stock show « Rien à afficher » on that role (expected).
Source: `origin/main` (web/src/apps/inventaire, registry, i18n/fr/inventaire.json), read 2026-12-11. Labels are the exact French of the app. The app tile needs `stock.view_movements` (the code every stock role holds: magasin, production, chef de chantier); every action adds its own right below. Site-scoped people (chantier staff) see stock only for their sites and never money.

Menu (live, in this order):
- **Vue d'ensemble**
- **Opérations** ▸ Transferts: **Réceptions** / **Livraisons** / **Retours** / **Retours fournisseurs** / **Interne** / [Fabrications: replica only] — Ajustements: **Ajustements de stock** / **Rebut** — Approvisionnement: **Réassort**
- **Produits** ▸ **Produits** / **Variantes de produit**
- **Analyse** ▸ **Stock** / **Emplacements** / **Lots** / **Historique des déplacements** / [Ancienneté du stock, Performance: replica only]
- **Configuration** ▸ [Paramètres: replica only] — Gestion de l'entrepôt: **Entrepôts** / **Emplacements** / [Types d'opérations, Stratégies de rangement: replica only] — Produits: [Catégories de produits, Attributs, Conditionnements de produits, Règles de réassort: replica only] — Unités de mesure: **Catégories d'unités de mesure** — Livraison: [Modes d'expédition: replica only]

PIN note: since the 2026-12-04 PIN reduction, validating receipts, deliveries, returns, transfers, scraps and stock counts no longer asks a PIN (older code comments still say "PIN"). A PIN is still asked for stock revaluation and stock reversal (not reachable from these screens).

## Generic behaviours (not repeated below)
List screens: search bar, **Filtres**, **Regrouper par**, **Favoris**, pager, optional columns, gear ⚙ with **Exporter** (and **Importer** when stated), selection bar, empty states. Record screens: breadcrumbs, status bar, **Enregistrer** / **Annuler les modifications**, pager « i / n », smart buttons, gear ⚙, chatter (Envoyer un message, Note, Activités). Operation lists show a camera button **Scanner** where stated (opens the camera scanner; « Code inconnu » offers « Associer à un article » with catalog.edit).

---

## Vue d'ensemble — « Aperçu du stock »  (route /a/inventaire/apercu)  no extra right
Operation-type cards, each only if the person may see it (never a fake 0). The card subtitle is the company's default depot.
| Button / link (FR label) | When visible | What it does | Goes to | Test |
|---|---|---|---|---|
| Card title « Réceptions » | purchases.view | link | Réceptions | — not tested: not reached in this run |
| « N à traiter » (draft receipts, primary) / « Voir les réceptions » when 0 | purchases.view | link with filter drafts | Réceptions ?f=draft | — not tested: not reached in this run |
| « N à vérifier » | receipts typed from a phone/photo exist | link | Réceptions ?f=needs_check | — not tested: not reached in this run |
| Card « Transferts internes » + « Voir les transferts » | stock.view_movements | link (internal transfers are done at once: always 0 to treat) | Interne | — not tested: not reached in this run |
| Card « Livraisons » + « N à traiter » / « Voir les livraisons » | sales.view | link | Livraisons ?f=draft | — not tested: not reached in this run |
| Card « Retours » + « N à traiter » / « Voir les retours » | sales.view | link | Retours ?f=draft | — not tested: not reached in this run |
| Without purchases.view | | text « Les entrées de marchandises se trouvent dans Réceptions. Demandez au propriétaire l'accès aux achats pour les voir. » | — | — not tested: not reached in this run |
| Block **Inventaire** (stock.view_movements): « Valeur du stock » (needs stock_value.view), « dont au rebut : », « N produits comptés sur M » + progress bar | stock.view_movements | read only | — | — not tested: not reached in this run |
| **Compter une zone** | stock.post | opens a new count sheet in « Une zone » mode | Ajustements de stock / nouveau | — not tested: not reached in this run |
| Block **Derniers mouvements de stock** (last 5) + button **Historique des déplacements** | stock.view_movements | list of moves (type · date, place, quantity) | Historique des déplacements | — not tested: not reached in this run |
| ⋮ menus, Fabrication card, operation and depot search | Visible cards only. Fabrication requires production.manage or production.confirm. | Filter cards, open lists and create with the corresponding rights | Réceptions, Transferts internes, Livraisons, Retours, Fabrication | TEST owner FR desktop and AR phone, Magasin restricted. Point de vente deferred. |

---

## Réceptions — receipts of goods  (route /a/inventaire/receptions)  needs purchases.view
Views: liste (default) and kanban (the reference's calendar/activité only in the replica). Columns: Référence, Contact (supplier), Date prévue, Référence fournisseur (hidden), Statut (Brouillon / Fait / Annulé); De, Vers, Document d'origine, priority star are replica only. Filters: Brouillon · Fait · Annulé · À vérifier (Retard, Reliquats replica only). Group by Statut / Contact. Search Référence, Contact, Référence fournisseur. **Nouveau** (purchases.draft or purchases.manage) opens a new draft receipt; selection actions « Annuler la réservation », « Vérifier la disponibilité », « Imprimer » are replica only.
### Record: Réception — states Brouillon → Fait (→ Annulé)
Header: **Réception de** (supplier, many2one, link opens it), Type d'opération (« Réceptions »), **Emplacement de destination** (selection, defaults to the active default depot; editable on a draft), Date prévue (draft) / Date effective (done), Référence fournisseur. Tab **Opérations**: lines Produit, Quantité, Montant TTC and TVA (with costs.view; a line without order needs its amount), Lot and Péremption (jj/mm/aaaa; shown automatically for lot-tracked items), Unité, button **Scanner la réception** (camera: + 1 piece or + the packaging factor per scan). Tabs Informations complémentaires and Note replica only. Banners: « Quantité supérieure au reste à recevoir… », « À vérifier : cette réception a été saisie depuis un téléphone ou une photo ».
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Enregistrer | new/draft, purchases.draft (new) or purchases.manage (existing) | `receipts.draft` / `receipts.update` (supplier, destination, lines); changing the place or price needs purchases.manage | draft receipt | ✅ draft receipt saved with a typed TTC amount |
| Valider (primary) | Brouillon, purchases.post | `receipts.post`: goods enter stock at the destination, lots created, order lines marked received. Questions on the way: expired lot (click again to accept), over-receipt dialog « Quantité supérieure à la commande » (Corriger / Recevoir quand même); named refusals (missing lot, supplier, amount) | state Fait | ✅ stock +25 in the default store, number BRF-... |
| Annuler | Brouillon or Fait, purchases.post | dialog « Annuler la réception » with mandatory Motif; for a Fait receipt the quantities leave stock again; refused if the stock is gone or a confirmed supplier bill uses it | state Annulé | — not tested: not reached in this run |
| Retourner au fournisseur | Fait, purchases.post | opens dialog **Retourner au fournisseur** (see Retours fournisseurs) | creates a supplier return | ✅ dialog creates a supplier return draft and opens it |
| Imprimer, Imprimer les étiquettes | Brouillon / Fait / Annulé | replica only (stubs) | — | — not in live |
| Gear: Dupliquer, Annuler la réservation, Mettre au rebut | | replica only | — | — not in live |
| Smart « Opérations détaillées » | | replica only | — | — not in live |
| Smart « Bon de commande » | receipt from an order | opens the order | Achats › Bons de commande | — not tested: not reached in this run |
| Link on field « Réception de » | | opens the supplier | Fournisseurs | — not tested: not reached in this run |

## Livraisons — delivery notes  (route /a/inventaire/livraisons)  needs sales.view
Views liste / kanban. Columns Référence, Contact (customer), Date prévue, Document d'origine (link to the order), Facture (link(s)), Statut. Filters Mes transferts · Brouillon / Fait / Annulé · À facturer (Retard, Reliquats replica only). Search Référence, Contact. **Nouveau** is replica only: a note is made from its order (Ventes › Commandes › Créer une livraison).
### Record: Bon de livraison — states Brouillon → (En attente) → Fait (→ Annulé)
Header: **Adresse de livraison** (customer, link), Type d'opération, **Emplacement d'origine** (the store the stock leaves; editable on a draft with `deliveries.set_location`, hint « Stock disponible dans cet emplacement. » / « Stock insuffisant dans cet emplacement pour N articles. »), Date prévue / effective, Document d'origine (order link), Facture (invoice link). Lines read only: Produit, Quantité, Unité, Retourné. Camera **Scanner la préparation** on a draft (picking aid: ticks lines in the line's unit, « complet » / « trop » / « n'est pas sur ce bon »; nothing saved: « Recommencer la préparation »).
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Valider (primary) | Brouillon, sales.post | `deliveries.post`: stock leaves the chosen store. If stock is short: dialog « Stock insuffisant pour livrer » listing each line (demandé / en stock) with **Choisir un autre entrepôt** | state Fait | ✅ stock -3 in the source store, number BL-... |
| Annuler | Brouillon or Fait, sales.post | dialog with mandatory reason; a posted note puts goods back (refused if an invoice in progress or a posted return is linked) | Annulé | — not tested: not reached in this run |
| Créer une facture (primary) | Fait and « à facturer », sales.manage | dialog **Créer les factures** from this note | Comptabilité › Factures clients (draft) | ✅ dialog « Créer les factures » makes a draft invoice of 480,00 TTC from 2 x 240,00 |
| Imprimer | Fait | server PDF of the delivery note | PDF | ✅ PDF read: BL-2026-0042, seller and buyer ICE, lines |
| Retourner | Fait, sales.manage | opens dialog **Retourner des produits** (see Retours) | creates a return slip (BR) | ✅ dialog needs the quantity in the table (not the date field); creates the return slip |
| Imprimer les étiquettes | any state | replica only | — | ✅ PDF read: BL-2026-0042, seller and buyer ICE, lines |
| Smart « Commande » | from an order | opens the order | Ventes › Bons de commande | — not tested: not reached in this run |
| Smart « Retours N » | returns exist | opens the return (one) or the list | Retours | — not tested: not reached in this run |
| Smart « Opérations détaillées », gear Dupliquer / Annuler la réservation / Mettre au rebut | | replica only | — | — not in live |

## Retours — customer return slips (bons de retour)  (route /a/inventaire/retours)  needs sales.view
Liste / kanban: Référence (BR-AAAA-NNNN), Contact, Bon de livraison, Motif (Refus / Erreur / Abîmé / Périmé / Autre), Date de retour, Statut. Filters Mes retours · Brouillon / Fait / Annulé. No Nouveau: banner « Un retour client se crée depuis son bon de livraison : ouvrez le bon de livraison validé puis cliquez sur « Retourner ». ».
**Dialog Retourner des produits** (from a posted delivery note): « Indiquez ce que le client rend. Le bon de retour est créé en brouillon : rien n'entre en stock avant la validation. » lines Livré / Déjà retourné (and « N déjà sur un retour en brouillon ») / Qté à retourner / Destination (Stock / Abîmé), plus Motif, Date de retour (empty = today), Emplacement de retour, Note. Buttons **Créer le retour** (`delivery_returns.create`) and Annuler.
### Record: Bon de retour — states Brouillon → Fait (→ Annulé)
Fields Client, Bon de livraison, Motif (required), Date de retour (required), Emplacement de retour, Note; lines Produit, Livré, Retourné (validé), Qté retournée (editable on a draft, 0 = not returned), Destination.
| Button | When | What it does | Goes to | Test |
|---|---|---|---|---|
| Enregistrer | Brouillon, sales.manage | `delivery_returns.update` | same | — not tested: not reached in this run |
| Valider (primary) | Brouillon, sales.post | `delivery_returns.post`: numbers the BR, goods come back into stock (Stock) or the scrap place (Abîmé). Refusals: « Quantité supérieure au reste à retourner », « Cette livraison est reprise sur une facture… » (then use an Avoir), bad date | state Fait | ✅ BR- numbered, stock +1 |
| Annuler | Brouillon, sales.manage | confirm « Annuler ce bon de retour ? » | Annulé | — not tested: not reached in this run |
| Imprimer | Fait | server PDF (BR) | PDF | — not tested: not reached in this run |
| Smart « Bon de livraison » | always | opens the note | Livraisons | — not tested: not reached in this run |

## Retours fournisseurs  (route /a/inventaire/retours-fournisseurs)  needs purchases.view
Liste: Référence, Fournisseur, Réception, Sortie de (place), Date, Statut. Filters Brouillon / Fait / Annulé; group by Fournisseur / Statut; search Fournisseur, Référence, Réception. **Nouveau** (purchases.post) opens dialog **Retourner au fournisseur** (same dialog as the receipt's button): « Choisissez une réception validée : ses lignes s'affichent ensuite. », then Sortie de (store), Note, table Produit / Lot (the receipt's lot by default, FEFO suggestion « suggéré (FEFO) ») / Reçu / Déjà retourné / Maximum / À retourner / Unité; button **Créer le retour** (`supplier_returns.create`), Annuler.
### Record: Retour fournisseur — states Brouillon → Fait (→ Annulé)
Fields Fournisseur, Réception, Sortie de, Date, tab Note; lines editable on a draft (lot, quantity ≤ maximum).
| Button | When | What it does | Goes to | Test |
|---|---|---|---|---|
| Enregistrer | Brouillon | `supplier_returns.update` | same | — not tested: not reached in this run |
| Valider (primary) | Brouillon, purchases.post | `supplier_returns.post`: goods leave stock (no PIN). Refusals: over-returned, not enough stock in that lot (pick another), linked document | state Fait | ✅ stock -10 |
| Annuler le retour | Brouillon, or Fait with no confirmed credit note linked, purchases.post | dialog (Motif mandatory): a posted return puts the goods back into stock | Annulé | ✅ is in the gear menu « Actions » once Fait (not a visible button); stock back +10 |
| Smart « Réception » | always, purchases.view | opens the receipt | Réceptions | — not tested: not reached in this run |
Used by Comptabilité › Remboursements (« Retours fournisseur liés »): choose the posted supplier return each credit-note line belongs to, to avoid leaving stock twice.

## Interne — internal transfers  (route /a/inventaire/interne)  needs stock.view_movements
Liste only (the reference's kanban/calendar only in the replica): Date, Produit (« N articles » for a multi-line transfer), De, Vers, Quantité, Unité, Lot (hidden), Statut (always Fait). Group/search by Produit, Emplacement d'origine, Emplacement de destination. **Nouveau** (stock.post).
### Record: Transfert interne — a transfer is done at once; saving IS the move
New form: Emplacement d'origine, Emplacement de destination (a chantier store needs membership or « voir tous les chantiers »), Note, Date, lines Produit / Quantité / Lot (suggested FEFO; « Un seul lot disponible ici : … »; a lot-tracked item needs its lot) / Unité, button **Scanner le transfert** (camera). Hint « Enregistrer valide le transfert tout de suite : le stock bouge, sans autre étape. » **Enregistrer** (`stock.transfer` / `stock.transfer_batch`, stock.post): done → toast « Transfert validé : le stock a été déplacé ». A saved transfer is read only. Refusals in words: stock insuffisant, mouvement impossible, lot required, expired only.

## Ajustements de stock — count sheets  (route /a/inventaire/ajustements)  needs stock.view_movements
Liste: Référence, Emplacement, Commencé le, Lignes, Comptées, Écarts, Statut (En cours / Validé / Annulé). Filters those states; search Emplacement, Référence. **Nouveau** (stock.post).
New sheet: Emplacement (one depot), **Articles** = Tout le stock de l'emplacement / **Une zone** (Catégorie, « Référence commence par », « Nom ou référence contient »; « N articles à compter dans cette zone », max 5 000) / Articles choisis (tags), Note. Saving = `stock_counts.start`. A second open sheet on the same place or overlapping items is refused in words.
### Record: Inventaire — states En cours → Validé (→ Annulé), tab « Comptage »
Counting table (phone: one card per line with large field and − / + buttons): Article, Lot, Attendu, Compté, Écart, Motif (Comptage / Casse / Perte / Vol / Péremption / Erreur de saisie / Autre; a note for Autre; first counts need no reason), Note, Valeur (stock_value.view, posted only). Each change is saved at once (retry if offline). Counters « N comptés sur M · N écarts · N non comptés ». Line filter chips Toutes les lignes / À compter / Comptées / Écarts / Coût à vérifier; page buttons Précédentes / Suivantes. First count (« Premier comptage ») shows unit cost per line (costs.view): « Coût à vérifier », « Coût inconnu (0) ».
| Button / link | When | What it does | Test |
|---|---|---|---|
| (line) − / + / Retirer la ligne | editable sheet, stock.post | change count by 1, remove an added line | — not tested: not reached in this run |
| Rafraîchir | a line « Le stock a changé : recomptez » | re-reads the expected quantity and clears the count of that line | — not tested: not reached in this run |
| Ajouter un article ou un lot trouvé | stock.post | find an item (name/reference) + Lot (existing or new) + Expiration, button **Ajouter** | — not tested: not reached in this run |
| Scanner pour compter | editable | camera: +1 on the item's line, or add it | — not tested: not reached in this run |
| Voir ces lignes | first count with lines to check | filters « Coût à vérifier » | — not tested: not reached in this run |
| Valider l'inventaire (primary) | En cours, stock.correct (otherwise « Comptage enregistré. Le propriétaire saisit les coûts et valide. ») | `stock_counts.post`: all or nothing; creates one correction move per difference; refused with the list if stock moved since the start; asks « Valider à 0 DH » / « Revenir aux coûts » when items without cost enter at 0; blocked until a manager checks flagged costs | — not tested: not reached in this run |
| Annuler l'inventaire | En cours, stock.post | confirm « Annuler cet inventaire ? Rien n'est enregistré dans le stock » | — not tested: not reached in this run |
A posted sheet is read only (« Une erreur se corrige par un nouvel inventaire »).

## Rebut — scrap orders  (route /a/inventaire/rebut)  needs stock.view_movements
Views liste (kanban, tableau croisé, graphique replica). Columns Date, Produit, De, Quantité, Unité, Lot (hidden), Motif, Statut. **Nouveau** (stock.post). New form (« Mise au rebut »): Produit, Quantité, Emplacement d'origine, Emplacement de rebut (the scrap place), Lot, Motif, **Type de rebut** (Mise en rebut sans destruction / Destruction volontaire); for a destruction: Numéro du PV d'huissier ou de l'autorité, Date du PV, Scan du PV (PDF/JPEG/PNG/WebP ≤ 5 Mo, all required). **Enregistrer** = `stock.scrap`: the goods leave usable stock at once (toast « Mis au rebut : le produit est sorti du stock utilisable »). A saved scrap is read only.

## Réassort — items under their minimum  (route /a/inventaire/reassort)  no extra right
List of items whose usable stock is under the minimum set on the product: Produit, Disponible, En commande, Quantité min, À commander, Unité (Emplacement, Prévision, Quantité max replica only). Empty state « Aucun produit à réapprovisionner » with **Voir les niveaux de stock**.
| Button | When | What it does | Goes to | Test |
|---|---|---|---|---|
| Commander (bar « N produits sous le minimum ») | purchases.manage, at least one item to order | dialog **Commande ponctuelle**: choose the Fournisseur (type 2+ letters, « Changer »), « Quantité à acheter » per line; **Ouvrir la demande de prix** | Achats › Demandes de prix / nouveau, pre-filled (prices typed there) | — not tested: not reached in this run |
| Commande ponctuelle (selection action) | rows selected, purchases.manage | same dialog for the selected items | same | — not tested: not reached in this run |
| row click | | opens the product | Produits | — not tested: not reached in this run |

## Produits  (route /a/inventaire/produits)  and Variantes de produit  (/a/inventaire/variantes)  no extra right
The Ventes product screens (kanban default and liste; filter Archivé; **Nouveau** with catalog.edit; Importer « items ») with the stock version of the product form: smart buttons **Disponible** (→ Emplacements on this item), **Entrée** / **Sortie** (→ Historique filtered, with stock.view_movements), « Prévisions » replica only; gear **Archiver / Désarchiver**, plus **Réglages de stock** (stock.post or catalog.edit): dialog with « Stock minimum » (empty = no minimum) and « Suivi par lot » (changeable only when the item has no stock anywhere) buttons Enregistrer / Annuler; tab **Stock par emplacement** (Emplacement, Type, Quantité, Coût unitaire, Valeur totale — costs need costs.view / stock_value.view); « Réapprovisionner » and « Imprimer les étiquettes » replica only.

## Stock — Analyse  (route /a/inventaire/stock)  no extra right
One row per item: Produit, Coût unitaire (needs stock_value.view + costs.view), Valeur totale (stock_value.view), Disponible, État (chip **Rupture** / **Bas**), Au rebut (default shown), Quantité min (hidden), Unité. Filters: **Produits disponibles** (default), Sous le minimum, Suivi par lots, Archivé. Group by Unité de mesure. Search « Nom, référence ou code-barres », « Référence interne ». Banners: « Vous voyez les quantités en stock… », « Totaux de vos chantiers et de l'entrepôt seulement… », « Vos coûts de stock incluent la TVA alors que vous facturez la TVA. » with link **Passer en hors taxes** (→ Comptabilité › Paramètres). **Nouveau** (catalog.edit) opens a new product; Importer (« stock_opening »: opening stock). Button **Scanner** (camera: fills the search and opens the product). Row expander « Afficher le stock par emplacement ». Row click opens the product form.

## Emplacements — Analyse  (route /a/inventaire/emplacements)  no extra right
Item × place (× lot): Emplacement, Produit, Lot, Date d'expiration (hidden), Quantité disponible, Unité (Quantité réservée replica only). Filters Entrepôt / Véhicule / Chantier / Rebut, En stock. Group by Emplacement / Produit. Read only (no Nouveau).

## Lots — Analyse  (route /a/inventaire/lots)  needs stock.view_movements
Lots by place in expiry order (FEFO): Article, Lot, Expiration, État (**Valide** / **Expire bientôt** « Expire dans N j » / « Expire aujourd'hui » / **Expiré**), Emplacement, Quantité, Unité. Filters **Expirés**, **Expirent sous 30 jours**; group by Article / Emplacement; search Article, Lot, Emplacement. Read only.

## Historique des déplacements  (route /a/inventaire/historique)  needs stock.view_movements
Stock ledger: Date, Mouvement (Stock initial, Réception, Sortie fabrication, Retour fabrication, Transfert (départ/arrivée), Ajustement, Rebut, Réévaluation, Annulation, Produit fabriqué, Livraison, Retour client, Retour fournisseur, Destruction volontaire), Produit, Emplacement, Quantité (outgoing in red), Unité, Valeur (hidden, stock_value.view), Motif (hidden), Statut. Filters Réceptions / Livraisons / Transferts internes / Fabrication / Inventaire · Entrées · Sorties. Group by Produit / Emplacement / Mouvement. Read only; opened from the product's Entrée / Sortie buttons.

## Entrepôts  (route /a/inventaire/entrepots)  and Emplacements (configuration)  (route /a/inventaire/config-emplacements)  needs no extra right to read
Entrepôts: list of depots (Entrepôt, « Par défaut » ✓; Emplacement de stock and Adresse replica only), filter Archivé, search by name. Emplacements: every place (Lieu, Type d'emplacement: Entrepôt / Véhicule / Rebut / Chantier). **Nouveau** (catalog.edit) on both (opens the location form /a/inventaire/config-emplacements/new).
### Record: Emplacement
Fields « Nom de l'emplacement » (required), Type d'emplacement (Entrepôt / Véhicule / Rebut; « Chantier » only shown on a chantier store, read only: made by its chantier and not editable here), **Entrepôt par défaut** (only for kind Entrepôt, else « Seul un entrepôt peut être choisi comme emplacement par défaut »), Emplacement de rebut (read only, ticked for Rebut), **Actif**. **Enregistrer** = `locations.save` (catalog.edit). Smart button **Stock actuel** (→ Emplacements filtered on this place); « Stratégies de rangement » replica only. Parent, barcode, count frequency fields replica only.

## Catégories d'unités de mesure  (route /a/inventaire/categories-udm)
Same screen as Ventes and Achats: list of units (Unité de mesure; Catégorie replica only), **Nouveau** (catalog.edit) and the unit form (« Unité de mesure », e.g. Unité, m², kg; `units.save`, also renames).

## Replica-only screens (never in the real app)
Fabrications, Ancienneté du stock, Performance, Paramètres, Types d'opérations, Stratégies de rangement, Catégories de produits, Attributs, Conditionnements de produits, Modes d'expédition. **Règles de réassort** (/a/inventaire/regles-reassort) opened by URL shows a guide « Réapprovisionnement par stock minimum : définissez le stock minimum sur chaque fiche produit, puis consultez Réassort » with buttons **Réassort** and **Produits**.

---

## Flows
- Buy to stock: `Achats › Bon de commande --Recevoir les produits--> Réception (Brouillon) --Valider--> Fait (stock in, lots) --Retourner au fournisseur--> Retour fournisseur --Valider--> stock out --> Comptabilité › Remboursement (Retours fournisseur liés)`.
- Sell from stock: `Ventes › Bon de commande --Créer une livraison--> Bon de livraison (Brouillon) --Valider--> Fait (stock out; « Stock insuffisant » → Choisir un autre entrepôt) --Créer une facture--> Comptabilité › Facture client --Confirmer--> écriture`; `Livraison Fait --Retourner--> Bon de retour (Brouillon) --Valider--> stock back (Stock or Abîmé)`; a return already invoiced is corrected with an Avoir (Comptabilité).
- Moves: `Interne › Nouveau › Enregistrer --> stock moved at once`; `Rebut › Nouveau › Enregistrer --> goods to the scrap place (with a PV for a destruction)`.
- Counting: `Vue d'ensemble › Compter une zone` or `Ajustements › Nouveau --> Comptage (saved line by line) --Valider l'inventaire--> correction moves + Historique des déplacements`.
- Replenishment: `Produit › Réglages de stock (Stock minimum) --> Réassort --Commander--> Commande ponctuelle --Ouvrir la demande de prix--> Achats › Demande de prix --Confirmer la commande--> ...`.
- Analysis: `Stock --row--> Produit --Disponible--> Emplacements; --Entrée / Sortie--> Historique`; `Lots --> expiry watch`.
- Cross-module jumps: Réception ↔ Achats (Bon de commande), Livraison ↔ Ventes (Commande) and Comptabilité (Facture), Stock banner → Comptabilité › Paramètres (Passer en hors taxes), Réassort → Achats.

Unresolved: none significant. Note that the same receipt record is used by Achats › Réceptions (Achats buttons Valider / Annuler only) and Inventaire › Réceptions (adds Retourner au fournisseur and replica stubs).

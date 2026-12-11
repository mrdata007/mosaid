# Ventes
> **Test des fonctions — 2026-12-11** · commit testé `8af909836` (main du 2026-12-11) · ✅ 42 · ❌ 0 · ⚠️ 21 · — 17

Menu: **Commandes** (Devis et commandes / Commandes / Clients / Relances / Mes clients) · **À facturer** (Commandes à facturer / Commandes faisant l'objet d'une vente incitative / Bons de livraison à facturer) · **Produits** (Produits / Variantes de produit / Listes de prix) · **Analyse** (Ventes / Vendeurs / Clients) · **Configuration** (Paramètres / Limites de remise / Portée des vendeurs / Zones de livraison / Alerte de crédit / Unités de mesure › Catégories d'unités de mesure, Conditionnements, Codes-barres d'emballage)

Source: `origin/main` (web/src/apps/registry.ts `VENTES`, web/src/apps/ventes/*, i18n/fr/ventes.json). Tile "Ventes" (indigo). No plan lock on any Ventes entry (only some Comptabilité entries are Pro).

## How to read this file
- **App rights**: the tile opens for `sales.view` (the office) or `sales.own` (a rep: only "Mes clients"). Each screen has its own right, given in its heading.
- **"stub" / replica only** = drawn in the replica build (VITE_REPLICA=1, to compare with Odoo) but hidden in the pilot / live build, never backed by data. They are listed so nothing is missed; the live user does not see them.
- **Menu entries that exist only in the replica build** (not reachable in live, even by URL): Équipes commerciales (Commandes group), Produits (Analyse group, "Analyse des produits de la vente"), Équipes commerciales (Configuration), Bons de commande › Modes d'expédition / Étiquettes, Produits › Attributs / Catégories de produits. All are empty stub lists (no table in the database). Paiements en ligne (Fournisseurs de paiement, Modes de paiement) is a dead "drop" entry: drawn inert in the replica build only, nothing behind it.
- **Common list screen** (every list below unless said): search box with facets (Filtres, Regrouper par, Favoris, "Ajouter un filtre personnalisé", "Enregistrer la recherche actuelle"), column picker "Colonnes optionnelles", pager, view switcher "Changer de vue", sortable headers, row click opens the record, "Nouveau" (when the create right is held), selection checkboxes with "Imprimer" when the list has a PDF, and the gear menu **Actions**: Exporter (downloads the list), Importer des enregistrements / Importer et imports récents (only lists with an import target and the import right). "Dupliquer" and "Supprimer" in the gear menus are replica stubs. When a list has ≤ 6 rows a small "Autres écrans · Ventes" link strip appears.
- **Common record screen**: breadcrumb, record pager "n / total", statusbar, action buttons, gear menu, chatter "Discussion" (Envoyer un message, Note, Activités, Pièces jointes, abonnés). Save bar: Enregistrer / Annuler les modifications; leaving with edits asks "Modifications non enregistrées" (Rester sur la page / Ne pas enregistrer / Enregistrer).
- **Aperçu** (every document form): opens an in-app preview "tel que votre client le verra" (no public link) with Télécharger (PDF), Imprimer, and "Retour en mode édition". "Accepter et signer" / "Refuser" there are replica stubs.
- **PIN**: since the 2026-12-04 reduction a PIN is asked only on rare high-stakes ops or above an amount (see the dialog notes). The code comments that still say "PIN" for posting an invoice are older than that.

---

## Devis et commandes — Devis  (route /a/ventes/devis)
Needs `sales.view`. Views: Liste (default), Kanban, Calendrier, Tableau croisé dynamique, Graphique, Activité.
List columns: Numéro (DV-…; a draft shows "Brouillon"), Date de création, Date du devis (hidden by default), Client, Activités, Montant hors taxes (hidden), Taxes (hidden), Total, Statut (pill: Devis / Devis envoyé / Bon de commande / Refusé / Expiré / Annulé), Expiration (hidden).
Tabs above the list "Filtrer par état": Tous / Brouillon / Envoyé / Accepté / Refusé / Expiré (the last as "Refusé / Expiré").
Filters: Mes devis (default on), Devis, Devis envoyé, Bons de commande, Refusés, Expirés. Group by: Client, Statut. Search fields: Client, Numéro. Page size 80; default sort date desc.
Buttons on the list: **Nouveau** (`sales.manage`) → /a/ventes/devis/new (blank quote form). Selection: **Imprimer** (quote PDF); "Créer des factures" is a stub. Gear menu Actions: Exporter; stubs (replica only): Saisie des revenus courus, Annuler les devis, Créer les factures, Marquer le devis comme envoyé.
Kanban card: customer, total, "number date", activity clock, status pill. Calendar: one chip per quote by date ("Client (Numéro)"). Pivot / Graphique: dimensions Client, Statut, Date du devis : Mois / Année; measures Montant hors taxes, Taxes, Total, Nombre. Activité view: planned activities on quotes ("Planifier une activité").

### Record: Devis — states: Devis (Brouillon) → Envoyé → Bon de commande (accepté); side states Refusé, Expiré, Annulé
Statusbar steps: Devis · Envoyé · Bon de commande; extra: Refusé, Expiré, Annulé. Title = number, or "Nouveau" / "Brouillon". Fields: Client (required; type to find; "Créer « Nom »" if you may create customers; read-only once saved), address block under the name (address, city, "ICE : …"), Projet (only on a quote made from a won tender, read-only), Expiration (date), Date du devis (read-only), Vendeur (read-only, when known), stubs: Adresse de facturation, Adresse de livraison, Conditions de paiement. Tabs: **Lignes de la commande**, Produits optionnels (stub), Autres informations (stub).
Lines (editable on a draft): Produit (type to find, or scan a barcode + Entrée), Description, Quantité, UdM, Qté de conditionnements and Conditionnement (optional columns, read-only), Prix unitaire, Rem.% (optional, shown), TVA, Hors taxes. A new quote opens with one empty starter line (ignored on save if untouched). Under the lines: the price proposal ("Calcul du prix…" / "Votre remise maximale sous le prix proposé : n %"), button **Remise** (put one % on all lines: dialog Remise › "Sur toutes les lignes de commande" › Appliquer / Ignorer), "Ajouter un produit"; section / note / catalogue links are stubs. Totals: Montant hors taxes, TVA, Total.
Notices above the sheet: orange credit alert (customer at/over limit; warning only), red "Bloqué (crédit)" strip if the customer is on credit hold, late-payer banner ("Client en retard de paiement : n j — montant en retard"), VAT-2026 banner if a line still has 7 % / 14 %, Calculateur link, and after Confirmer the **« Fait — et ensuite ? »** panel (see Flows).

| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Enregistrer / Annuler les modifications | draft or new quote, `sales.manage` | `quotes.create` / `quotes.update`; prices of changed lines are fetched first (`prices.for_line`: price list, customer prices, rules); refused if a line is under the proposed price by more than the person's limit ("Remise refusée…") or a retired VAT rate is used | same record; a new quote gets its id | ✅ |
| Envoyer par e-mail | state Devis (primary) and Envoyé, `sales.manage` | opens dialog "Envoyer le devis par e-mail" (see Dialogs); sending a draft numbers it and marks it Envoyé | state Envoyé | ✅ |
| Envoyer la facture pro forma | state Devis, and Bon de commande | stub (replica only) | — | — not in live: replica stub (absent from the live toolbar) |
| Confirmer | Devis (secondary) / Envoyé (primary), `sales.manage` | `quotes.confirm`: numbers a draft, accepts it and makes the sales order in one step. Refused (409 `credit_hold`) while the customer is on credit hold; credit limit only warns. Sets the next-step panel | same record becomes "Bon de commande"; smart button "Bon de commande" appears | ✅ |
| Aperçu | every state | in-app preview of the document | preview screen | ✅ |
| Annuler | Devis and Envoyé, `sales.manage`; asks "Annuler le devis — Le devis passera à l'état « Annulé ». Continuer ?" | `quotes.cancel` | state Annulé (read-only) | ✅ |
| Créer la facture | state Bon de commande with an order, `sales.manage` | opens the order → invoice dialog (Créer les factures) on the quote's order | draft invoice (see Flows) | ✅ |
| Annuler (grey) | state Bon de commande | stub (cancelling an order is done on the order) | — | — not in live: replica stub |
| Bon de commande (smart button) | after confirm | opens the sales order | Ventes › Commandes › that order | ✅ |
| Calculer avec le Calculateur de devis | new quote, `calc.use` | opens Calculateur with the customer handed over; "Faire le devis" there comes back to a new quote | Calculateur › Calculs | ✅ |
| Ouvrir le calcul / Détacher du calcul / Annexe du devis (PDF) | quote made from a calculation (Ouvrir: draft or sent; Détacher: draft, `sales.manage`; Annexe: `sales.view`) | open the linked calculation; make it an ordinary quote (`calc.detach_quote`); file the calculation's annex PDF with the quote's documents | Calculateur › Calculs ?id= / same record | — needs a quote made from a calculation (Calculateur tester); absence on a manual quote verified |
| Calculer cette offre | manual draft quote, `sales.view`, not linked | `calc.create` (origin quote_copy) with the quote's lines as free lines; quote unchanged | Calculateur › Calculs ?id= | ✅ |
| Imprimer (gear) | saved quote | server quote PDF | PDF | ✅ |
| Marquer le devis comme Envoyé (gear) | draft, `sales.manage` | `quotes.send`: numbers and dates it today, no e-mail | state Envoyé | ✅ |
| Marquer comme refusé (gear) | state Envoyé, `sales.manage` | `quotes.refuse` (a lost quote is not a cancelled one) | state Refusé | ✅ |
| Dupliquer / Supprimer / Partager (gear) | saved quote | stubs (replica only) | — | — not in live: replica stubs (absent from the live gear) |

States: **Accepté** quote stays on screen as "Bon de commande"; **Annulé**: only Envoyer la facture pro forma (stub) and Aperçu; **Refusé / Expiré**: only Aperçu. A 409 "already decided" (done elsewhere meanwhile) reloads the quote and says "Ce devis a déjà été confirmé : bon de commande …".

---

## Devis et commandes — Commandes  (route /a/ventes/commandes) — title "Bons de commande"
Needs `sales.view`. Views: Liste, Kanban, Calendrier, Tableau croisé dynamique, Graphique, Activité.
Columns: Numéro (BC-…), Date de la commande, Client, Activités, Montant hors taxes (hidden), Montant à facturer (hidden), Total, Statut de la facture (À facturer / Entièrement facturé / Rien à facturer), Statut (hidden: Bon de commande / Clôturée / Annulé). Filters: Mes commandes, À facturer. Group by: Client, Statut. Search: Client, Numéro. Pivot / Graphique dimensions: Client, Statut, Date de la commande : Mois / Année; measures Montant hors taxes, Taxes, Total, Nombre.
Buttons: **Nouveau** (`sales.manage`) → starts a new quote (/a/ventes/devis/new): an order is born from a quote. Selection: **Créer des factures** (`sales.manage`) → dialog Créer les factures on the chosen orders (one draft per order). Gear: Exporter; "Annuler" is a stub.

### Record: Bon de commande — states: Bon de commande (open, optionally Verrouillé) → Clôturée (old rows) / Annulé
Statusbar: Devis · Envoyé · Bon de commande; extra Clôturée, Annulé. Read-only form (lines are written once by the database). Fields: Client (opens the customer card), Date de la commande, Vendeur, stubs for addresses / terms. Lines: Produit, Description, Quantité, **Livré**, **Facturé**, UdM, (Qté de conditionnements / Conditionnement optional), Prix unitaire, Rem.% (optional), TVA, Hors taxes; totals. Pill "Verrouillé" when locked. Orange credit alert / red credit-hold strip while open.

| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Créer une livraison | open order with something left to deliver, `sales.manage` (primary when nothing to invoice) | dialog "Créer une livraison": per line quantity to send (pre-filled with what is left, never more) from the default warehouse ("Emplacement d'origine"); `deliveries.create` makes a DRAFT delivery note, stock moves only when it is validated in Inventaire. Refused while customer is on credit hold at validation | opens the draft delivery note in Inventaire › Livraisons | ✅ |
| Créer une facture | invoice status À facturer, `sales.manage` (primary) | dialog Créer les factures: "Facture normale" (Acompte (pourcentage) / Acompte (montant fixe) are disabled, "Bientôt"); `invoices.create…` makes a draft invoice from the lines ready to invoice (ordered or delivered quantities per product policy) | draft invoice (opens it) | ✅ |
| Envoyer la facture pro forma | À facturer; also on cancelled | stub | — | — not in live: replica stub |
| Envoyer par e-mail | open order | stub | — | — not in live: replica stub on the order form |
| Aperçu | every state | preview ("Bon de commande") | preview | ✅ |
| Annuler | open, unlocked, `sales.manage`; asks "Annuler la commande {n} de {client} ?" (keeps its number; a draft delivery note is cancelled with it) | `orders.cancel`; refused if a posted delivery or an invoice exists ("Un bon de livraison ou une facture existe déjà…") | state Annulé | ✅ |
| Verrouiller | open, unlocked, only if Paramètres › "Verrouiller les ventes confirmées" is on, `sales.manage` | `orders.lock` (no dialog; cancel disabled while locked) | pill Verrouillé | ✅ |
| Déverrouiller | locked | `orders.unlock` | unlocked | ✅ |
| Mettre en devis | cancelled | stub (never built: a new deal = a new quote) | — | — not in live: stub on cancelled orders |
| Devis (smart button) | order born from a quote | opens the quote | Ventes › Devis | ✅ |
| Livraison / Livraison n (smart) | ≥ 1 delivery note, needs `stock.view_movements` + `sales.view` | one note opens it, several open the customer's list | Inventaire › Livraisons | ✅ |
| Factures n (smart) | ≥ 1 invoice | one opens it, several open the customer's invoices | Ventes › Factures (route /a/ventes/factures) | ✅ |
| Imprimer (gear) | saved | order PDF (ANNULÉ mark if cancelled) | PDF | ✅ |
| Dupliquer / Supprimer / Partager (gear) | — | stubs | — | — not in live: replica stubs (absent from the live gear) |
"Nouveau" on the order form starts a new quote.

---

## Devis et commandes — Clients  (route /a/ventes/clients)
Needs `partners.view` (list); same screen is **Contacts › Contacts** (see contacts.md) and **Comptabilité › Clients**. Views: Kanban (default), Liste. Kanban card: name, city, picture (company / person), initials, activity clock, counters "Ventes n" and "Factures n" (only with `sales.view`, only when > 0). List columns: Nom, Téléphone, E-mail (stub), Vendeur (stub), Activités, Ville, Pays (stub). Filters: Particuliers, Sociétés, Archivé (archived hidden unless chosen). Group by: Ville. Search: "Nom, téléphone, ICE ou ville" (default), Nom, Téléphone, Ville, ICE. Buttons: **Nouveau** (`partners.edit`), Gear: Exporter, Importer (customers import). Empty state offers "Importer depuis Excel".

### Record: Client — states: actif / Archivé; Checker status banner (En attente du Contrôleur / Refusé par le Contrôleur)
Top radio "Type": Particulier / Société. Title field Nom (required, e.g. "Menuiserie Atlas"). Fields: Adresse, Ville, ICE (15 digits, with hint "Nécessaire pour confirmer une facture à une société"), Identifiant fiscal (IF), RC, Ville du RC (tribunal), Patente (TP), Raison sociale, Téléphone, Délai de paiement (jours) (note if > 120 days: see the accountant). Save: creates / updates the customer; any change to a legal field (raison sociale, ICE, IF, RC, ville RC, patente, adresse, ville, type) goes to the Contrôleur (Vérification) — toast "Enregistré. Les informations légales sont envoyées au Contrôleur pour vérification." / "Client créé. Ses informations sont envoyées au Contrôleur pour vérification."
Smart buttons (when `sales.view`): **Devis** (all quotes of the customer), **Ventes n** (orders), **Factures n** (posted invoices), **Projets** (Projets list searched on the customer).
Tabs (existing customer only): **Ventes & achats** (block "Ventes": Vendeur — `customers.set_salesperson`, `sales.manage`; Zone and Note de visite — `customers.set_visit`, `partners.edit`; Enregistrer; then for `sale_prices.view`: Liste de prix selector, "Prix du client" table Produit / Unité / Prix / Valable jusqu'au with "Ajouter un prix" and "Supprimer le prix" for `pricelists.manage`), **Comptabilité** (`payments.view`; "Limites de crédit": Limite de crédit, Jours de retard max., Enregistrer for `credit.manage` — may ask PIN; "Crédit du client" card: Factures ouvertes, Chèques et LCN en attente, Livré non facturé, Commandes ouvertes, Acomptes et avoirs, Encours total, colour green / orange / red), **E-mails** (`partners.view`; E-mail, Langue Français / العربية, "Ne pas envoyer d'e-mails automatiques", Enregistrer — `partners.edit`), **Espace client** (`portal.manage`; "Contacts autorisés sur l'espace client": Nom du contact, Adresse e-mail, Langue de l'espace, **Inviter sur l'espace client** → confirmation card "Vérifiez bien l'adresse avant d'inviter" → **Confirmer et envoyer l'invitation** / Annuler; per contact **Révoquer**; "Dernières consultations" log; banner if the portal is off company-wide).
Gear menu (**Actions**): Archiver / Désarchiver (`partners.edit`), **Bloquer le client** / **Débloquer le client** (`credit.manage`: dialog "Motif" required → Bloquer / Débloquer, Annuler, Réessayer; may ask PIN; effect: while held, orders cannot be confirmed nor delivered, quotes / invoicing of delivered goods / payments stay possible), Dupliquer, Supprimer (stubs). When on hold a red strip "Bloqué (crédit)" shows reason, since-date, who, with **Débloquer** (`credit.manage`).

---

## Devis et commandes — Relances  (route /a/ventes/relances)
Needs `collection.view`. Page (shared with Comptabilité › Clients › Relances): "Relances clients" — one card per customer in late payment, largest debt first, days-late badge, last reminder date. Per card: **Partager** (share the fixed-template message, logged), **Email** (`collection.send`; preview dialog "Aperçu de l'e-mail de relance" with Destinataire, Objet, PDF of posted invoices attached; **Envoyer l'e-mail**), **Pause** (dialog Motif de la pause + Jusqu'au) / **Reprendre**. Off state "Les relances ne sont pas activées" with "Réglages des relances" (Paramètres › E-mails automatiques). Details in comptabilite.md.

---

## Devis et commandes — Mes clients  (route /a/ventes/mes-clients) — the rep's phone screen
Needs `sales.own`; online only; phone width first; uses only `rep.*` ops (never a cost or a credit amount).
1. **Cards**: search box "Rechercher un client"; one card per customer (name, open balance "Solde ouvert : …", colour, red "Bloqué (crédit)" badge + reason when held). Empty: "Aucun client — Le bureau vous attribue vos clients." Which customers appear is set in Configuration › Portée des vendeurs.
2. **Customer page** (?c=): lists "Devis" and "Commandes" of that customer (status chips Brouillon / Envoyé au bureau / Envoyé au client / Confirmé / Clos; orders En cours / Terminée / Annulée), **Nouvelle commande**, back "Mes clients".
3. **Draft / "Nouvelle commande"** (?c=…&q=new or ?q=quote): "Ajouter un produit" (search "Rechercher un produit"), per line Moins / Plus / Retirer, unit, quantity, price proposed from the price list (or "Pas de prix : voir le bureau"), discount (refused above the rep's limit: "Remise au-delà de votre limite"), totals "Total HT … · TTC …". Buttons **Enregistrer le brouillon** (`rep.quote_create` / `rep.quote_update`) and **Envoyer au bureau** (`rep.quote_submit`: no number, the office confirms: "Envoyé au bureau : il le confirmera."). A held customer shows the red strip: still can draft and send. Read-only ("Lecture seule") once sent.
Goes to: the office then finds the quote under Devis (confirm there). unclear: whether a submitted rep draft is marked in the Devis list — the web side only shows the state chip "Envoyé au bureau" on the rep's own screen.

---

## À facturer — Commandes à facturer  (route /a/ventes/a-facturer)
Needs `sales.view`. Same data as Commandes with the filter "À facturer" always on (not shown as a facet), no Nouveau. Views in order: Liste, Calendrier, Graphique, Tableau croisé dynamique, Kanban (Activité is a replica stub). Same columns / filters (Mes commandes) / group-by as Commandes. Empty state "Rien à facturer — Les commandes confirmées dont les livraisons ne sont pas encore facturées apparaissent ici."
Buttons: selection **Créer des factures** (`sales.manage`) → Créer les factures dialog (one draft per chosen order, with per-order result lines "Facture brouillon créée — Ouvrir" or the refusal "Déjà facturé ou brouillon existant." etc.; one result opens the invoice at once; a failed one offers Réessayer — same event ids, nothing created twice). A row opens the order form (with its Créer une facture).

## À facturer — Commandes faisant l'objet d'une vente incitative  (route /a/ventes/ventes-incitatives)
Needs `sales.view`. Always empty list (no upsell rule in the database) with the help box "Aucune vente incitative à réaliser." and the two explanation paragraphs. No buttons. Counts as a stub-like informational screen.

## À facturer — Bons de livraison à facturer  (route /a/ventes/livraisons-a-facturer)
Needs `sales.view`. Mosaid's own screen: posted delivery notes not yet on a live invoice. Columns Numéro, Date de livraison, Client, Statut (Brouillon / Validé / Annulé); filter "Mes bons de livraison"; group by Client; search Client, Numéro. Empty: "Aucun bon de livraison à facturer".
Buttons: selection **Créer une facture** (`sales.manage`) → dialog Créer les factures on the chosen notes: one draft invoice from the notes (`invoices.create_from_deliveries`; all notes must be the same customer, else "Ces bons de livraison sont de clients différents…"). A row opens the delivery note form (Inventaire's form shown here) — its own buttons are in inventaire.md.

---

## Produits — Produits  (route /a/ventes/produits)
Needs `sales.view`. Views: Kanban (default), Liste. A product = a stock item. List columns: ★ (stub), Nom du produit, Référence interne, Étiquettes de modèle de produit (stub), Prix de vente (`sale_prices.view`), Coût (`costs.view`), En stock, Prévu (stub), Unité. Kanban card: photo, name, "En stock : qty unit". Filter: Archivé (archived hidden otherwise). Group by: Unité de mesure. Search: "Nom, référence ou code-barres", Produit, Référence interne. Buttons: **Nouveau** (`catalog.edit`), gear Exporter, Importer (items import; the empty state offers "Importer depuis Excel").

### Record: Produit — no states (actif / archivé)
Header: ★ (stub), "Nom du produit" (required), photo box, stub check boxes "Peut être vendu / Peut être acheté / Peut être inséré dans une note de frais", smart buttons Documents, Entrée/Sortie, Nomenclature, Stratégies de rangement (+ Plus menu: Points qualité, Vendu) — all stubs (replica only). Buttons Réapprovisionner, Imprimer les étiquettes: stubs.
Tabs: **Informations générales** (Type de produit Stockable / Service / Consommable; Politique de facturation Quantités commandées / Quantités livrées, with help text; Unité de mesure (locked after any stock movement: "L'unité de mesure est fixe après un mouvement de stock."); UdM achat (stub); Prix de vente "par unité" with HT/TTC hint (`sale_prices.view`); Taxes à la vente (20 %/10 %/0 %, retired rates flagged); Coût (`costs.view` to see, `costs.edit` to change; average stock cost shown under it); Catégorie de produit; Référence interne (required once saved); Code-barres (stub); Étiquettes (stub)); **Attributs et variantes** (stub); **Vente** (saved product only: "Conditionnements" — tags "Carton de 12" with ratio, "Ajouter un conditionnement" / "Modifier le conditionnement" / Retirer (unit, Contient, Libellé, Ventes / Achats flags), link **→ Codes-barres**, "Codes-barres" list with Ajouter / retirer, "Poids" Enregistrer; all `catalog.edit`; refused if a document already uses the unit); **Inventaire** (En stock, Stock minimum, Suivi par lots); **Stock par entrepôt** (saved product, per-store breakdown, costs only with the cost rights); **Comptabilité** (stub).
Gear: **Archiver / Désarchiver** (`catalog.edit`), Dupliquer, Supprimer (stubs). Save = `items.save` (only changed keys).

## Produits — Variantes de produit  (route /a/ventes/variantes)
Needs `sales.view`. Same stock items (one item = one variant). Views: Liste (default), Kanban. Columns: Référence interne, Nom, Valeurs de la variante (stub), Prix de vente, Coût, En stock, Prévu (stub), Unité. Same filters, search, **Nouveau**, form as Produits.

## Produits — Listes de prix  (route /a/ventes/listes-prix)
Needs `sales.view` + `sale_prices.view`. View: Liste (the reference also has Kanban). Columns: Nom de la liste de prix, Par défaut (pill), Prix (Hors taxes / TTC), Validité ("du … au …"), Règles (count). Filter Archivé; search by name. Buttons: **Nouveau** (`pricelists.manage`).
### Record: Liste de prix — states: active / archivée (banner "Cette liste est archivée : elle ne s'applique plus.")
Fields: title Nom de la liste de prix ("par ex. Revendeurs"), Liste par défaut (checkbox; an archived list cannot be default), Prix saisis (Hors taxes / TTC, read-only), Valable du / Valable jusqu'au (start after end refused). Tab **Règles**: table Appliquer sur, Unité, Quantité min., Validité, Prix, Prix aujourd'hui (preview); link **Ajouter une ligne** → dialog "Créer des règles de liste de prix" (Appliquer: Remise (% sur prix de vente) / Prix fixe (par unité); Produit, Unité, Quantité minimum, Valable du / jusqu'au; **Enregistrer & fermer**, **Enregistrer & créer**, Ignorer); click a rule = "Modifier la règle"; **Supprimer la règle** (asks, definitive). Gear: Archiver / Désarchiver, Importer des prix (Excel, `price_rules` import). Needs `pricelists.manage` to write.

---

## Analyse — Ventes / Vendeurs / Clients  (routes /a/ventes/analyse-ventes, analyse-vendeurs, analyse-clients)
Needs `sales.view`. Views: Graphique (default) and Tableau croisé dynamique (the reference's "Liste" is not built). Backed by orders.aggregate (sums by the database; cancelled orders left out). Titles: "Analyse des ventes", "Analyse des ventes par vendeur", "Analyse des ventes par client". Filters: Devis (stub), Bons de commande, Date de la commande (365 derniers jours default + months/quarters/years), À facturer, Entièrement facturé (stub). Group by: Vendeur, Client, Statut, Date de la commande (live); Équipe commerciale, Pays du client, Secteur d'activité du client, Produit, Variante de produit, Catégorie de produit (stubs). Measures live: Montant hors taxes à facturer, Total, Total hors taxes, Nombre; stubs: Nombre de lignes, Montant de la remise, Montant hors taxes facturé, Poids brut, Qté à facturer / à livrer / commandée / facturée / livrée, Remise %, Volume. Defaults: Ventes = line chart by month; Vendeurs = bars per salesperson sorted desc; Clients = bars per customer (opens grouped by Client). Controls in the views: bar / line / pie, empilé, croissant / décroissant, "Inverser les axes", "Tout déplier", "Télécharger en Excel (.xlsx)", "Insérer dans une feuille de calcul" (stub).
**Analyse — Produits** (/a/ventes/analyse-produits): replica only, stub (no per-line aggregate).

---

## Configuration — Paramètres  (route /a/ventes/parametres)
Needs `sales.manage` (writing the live switch needs `company.edit`). Odoo-look settings page with a left list of apps (Paramètres généraux, CRM, Ventes, …) and sections: Catalogue de produits, Tarif, Devis & Commandes, Expédition, Facturation, Connecteurs. Almost every box is an inert stub (replica only): Variantes, Grille de saisie des variantes, Unités de mesure, Envoyer le contenu par e-mail., Conditionnements de produits, Remises, Remises fidélité & cartes cadeaux, Listes de prix, Compte client, Marges, Valeurs par défaut, Modèles de devis, Avertissements de vente, Générateur de devis en PDF, Facture pro forma, Modes de livraison, UPS / DHL Express / FedEx / USPS / Bpost / Easypost / SendCloud / Shiprocket, Politique de facturation, Acomptes, Synchronisation Amazon. Three links inside (Attributs, Unités de mesure) are replica stubs.
Live boxes:
| Box | Behaviour | Test |
|---|---|---|
| Verrouiller les ventes confirmées | the one writable switch (`company.set_lock_confirmed_orders`, `company.edit`): when on, orders confirmed from then on can be locked (button Verrouiller on the order) | ✅ |
| Prix TTC | read-only: shows whether quotes / orders / invoices are typed VAT-included | — not tested: no scenario run for this row in this pass |
| Facturation en service | read-only; while off, link "Activer la facturation dans Comptabilité › Paramètres" (Comptabilité › Configuration › Paramètres, where the owner switches it on) | — not tested: no scenario run for this row in this pass |
| Taux de TVA | read-only text of the active rates (e.g. "20 %, Exonéré (0 %)"; "… (plus en vigueur en 2026)" for 7/14 %) | — not tested: no scenario run for this row in this pass |
Buttons: Enregistrer / Annuler.

## Configuration — Limites de remise  (route /a/ventes/limites-remise)
Needs `pricelists.manage`. Two tables, **Rôles** (Rôle, Remise max.) and **Personnes** (Personne, Limite propre, Limite appliquée): how far below the proposed price each role / person may go. Role without value = 0 %; person without value follows the role; the owner has no limit (not listed); your own row and role are read-only. **Enregistrer** per row (`discount_limits.set`, step-up PIN window). Errors "Le propriétaire n'a pas de limite…" etc.

## Configuration — Portée des vendeurs  (route /a/ventes/portee-vendeurs)
Needs `pricelists.manage`. Same layout: **Rôles** (Rôle, Clients vus: Ses clients / Tous les clients) and **Personnes** (Réglage propre, Effectif: Non réglé / Comme son rôle). Decides which customers a rep (`sales.own`) sees in Mes clients; the sales office sees all. Enregistrer per row.

## Configuration — Zones de livraison  (route /a/ventes/zones-livraison)
Needs `partners.edit`. Table Ordre, Zone, Active; rename / move / archive in place; "Nouvelle zone" + **Ajouter**; **Enregistrer**. Customers take a zone on their form (tab Ventes & achats).

## Configuration — Alerte de crédit  (route /a/ventes/alerte-credit)
Needs `credit.manage`. One field "Orange à partir de … % de la limite" (1–100, default 80), **Enregistrer** (`company.set_credit_warn_pct`, may ask PIN). Warning only: nothing is blocked by the limit.

## Configuration — Unités de mesure › Catégories d'unités de mesure  (route /a/ventes/categories-udm) — title "Unités de mesure"
Needs `sales.manage` to open; **Nouveau** needs `catalog.edit`. List: Unité de mesure (code), Catégorie (stub). Search by code. Row opens the unit form: one field "Unité de mesure" ("par ex. Unité, m², kg"), save = `units.save` (create / rename).
## Configuration — Unités de mesure › Conditionnements  (route /a/ventes/conditionnements)
Read-only list of every product packaging: Produit, Conditionnement, Contient, Unité, Ventes, Achats, Codes-barres. No Nouveau; rows open nothing (edit on the product's tab Vente).
## Configuration — Unités de mesure › Codes-barres d'emballage  (route /a/ventes/codes-barres)
Read-only list: Produit, Code-barres, Unité. Search Produit / Code-barres. Empty: "Aucun code-barres — Les codes-barres se saisissent sur la fiche du produit." The product tab link "→ Codes-barres" opens it pre-searched on that product.

### Replica-only stub lists (hidden in live)
Équipes commerciales (Ventes and Configuration), Modes d'expédition, Étiquettes, Attributs, Catégories de produits: header + blank rows only (columns: Équipe commerciale / Alias / Chef d'équipe; Mode de livraison / Fournisseur; Nom de l'étiquette / Couleur; Attribut / Type d'affichage / Mode de création des variantes; Catégorie de produit), filter Archivé, no data.

---

## Screens reached from Ventes but listed in the Comptabilité menu
**Factures clients** (route /a/ventes/factures, not in the menu; Comptabilité has the same invoices as Clients › Factures). Needs `sales.view`. List only. Title "Factures clients". Tabs: Toutes / Brouillon / À payer / En retard / Payée. Columns: Numéro (or "Brouillon" / "Solde d'ouverture"), Client, Date de facturation, Date d'échéance, Montant hors taxes (hidden), Total, Statut du paiement (Non payées / Partiellement réglé / En paiement / Payé / Soldé par avoir), Statut (Brouillon / Comptabilisé / Annulé / Solde d'ouverture). Filters: Mes factures, Brouillon, Comptabilisé, Non payées, En retard, Payées. Group by Client, Statut. Search Client, Numéro, Identifiant du client. **Nouveau** (`sales.manage`) → dialog **Nouvelle facture** (free-form draft: Client with search "Nom, 2 lettres min.", Date de facturation, Date d'échéance (proposed from the customer's payment terms), lines Article / Libellé / Quantité / Unité / Prix unitaire / TVA, "Ajouter une ligne", totals "Récapitulatif des montants"; **Créer la facture brouillon** / Annuler; leaving asks Enregistrer le brouillon / Ne pas enregistrer / Rester).

### Record: Facture client — states: Brouillon → Comptabilisé (→ payment pill Non payées → Partiellement réglé / En paiement → Payé / Soldé par avoir); Annulé. Credit note = "Note de crédit client"; opening balance = "Solde d'ouverture" (read-only)
Draft: dates and lines editable with `sales.manage` (a line made from a delivery note is read-only; one from an order keeps its item). Ribbon PARTIEL / EN PAIEMENT / PAYÉ / SOLDÉ PAR AVOIR on a posted one. Strip "Montant dû / Échéance" and late banner; banner "La facturation n'est pas encore active pour votre société : cette facture reste un brouillon, sans numéro." if invoicing is off. Totals include per-rate base / tax when several VAT rates, "Payé le …", "Montant dû".
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Confirmer | draft invoice, `sales.post` (primary) | confirmation sheet "Confirmer cette facture ?" (customer, number it will get, HT / TVA / TTC, "Une fois confirmée, elle ne peut plus être modifiée ni supprimée") → `invoices.post`: legal number, accounting entry, stock check. Refusal dialogs: "La facturation officielle n'est pas active" (owner gets "Activer la facturation officielle" link), "Vérification requise avant confirmation" (company / customer / first-invoice checks with "Demander la vérification…" buttons → `invoices.request_check`), "Mentions légales manquantes" (with "Compléter la fiche du client / de la société"), "Justifier la TVA à 0 %" (Art. 91 / 92 / 94 per 0 % line, "Enregistrer les justificatifs"), "Articles pas encore livrés" (button **Créer la livraison et confirmer**: chooses the warehouse, posts delivery + invoice together) | state Comptabilisé; « Fait — et ensuite ? » panel | ✅ |
| Aperçu | any | preview with draft mark | preview | ✅ |
| Annuler | draft, `sales.manage`; asks "Annuler la facture brouillon de {client} ?" | `invoices.cancel_draft`; quantities become to-invoice again on the order | state Annulé | ✅ |
| Numériser le document | draft | stub | — | — not in live: replica stub on the draft invoice |
| Envoyer par e-mail | posted invoice, `sales.manage` | dialog "Envoyer la facture par e-mail" (PDF attached) | e-mail sent | ✅ |
| Enregistrer un paiement | posted, something owed (needs `payments.view` to know), `payments.record` | Comptabilité's payment dialog allocated to this invoice (`payments.record`; PIN only above the amount threshold) | payment, invoice becomes En paiement / Payé | ✅ |
| Télécharger XML (UBL 2.1) | posted invoice or credit note (not opening balance), unless the company module "ubl" is off | downloads the e-invoice file; if data is missing a dialog "Le fichier XML ne peut pas être créé" lists what to fix | XML file | ✅ |
| Avoir | posted invoice, `sales.manage` | dialog "Avoir": quantities to credit per line (blank / 0 skips; partial allowed), per item "Retour en stock" (Pas de retour en stock / Retour en stock / Retour en stock (abîmé)) and Lot for lot-tracked items; **Extourner** / **Extourner et créer une facture** / Ignorer → `credit_notes.create` | draft credit note (opens it) | ✅ |
| Confirmer (credit note) | draft credit note, `sales.post` | "Confirmer cet avoir ?" → `credit_notes.post` (PIN above amount threshold) | posted credit note, customer owes less | ✅ |
| Envoyer & Imprimer, Enregistrer un paiement (credit note) | posted credit note | stubs | — | — not in live: replica stubs on posted credit notes |
| Facture corrigée (smart) | credit note | opens the invoice it corrects | invoice | ✅ |
| Bons de commande (smart) | invoice made from an order | opens the order | Ventes › Commandes | ✅ |
| Paiement / Paiements n (smart) | invoice with payments, `payments.view` | one opens it, several open the customer's payments | Comptabilité › Paiements | ✅ |
| Imprimer (gear) | saved | invoice PDF | PDF | ✅ |
| Traitement de la TVA à la source (gear) | draft, `sales.manage` | dialog "Retenue de TVA ou justificatif espèces" | same | ✅ |
| Justifier la TVA à 0 % (gear) | draft with a 0 % line | the exemption dialog | same | ⚠️ works, but the gear label in the live app is « Renseigner les justificatifs » (the map said « Justifier la TVA à 0 % ») |
| Justifier la TVA en comptabilité (gear) | posted with a 0 % line missing its justification, `ledger.setup` | historic exemption dialog | same | — needs a posted invoice with a 0 % line missing its justification (posting a 0 % line requires one first) and the ledger rights; absence on a normal invoice verified |
| Annuler le lettrage (gear) | any payment still allocated, `payments.record` | `payments.release_allocation` (PIN above amount): the amount becomes due again | invoice reopened | ✅ |
| Dupliquer / Supprimer / Partager (gear) | posted / draft | stubs | — | — not in live: replica stubs (absent from the live gear) |

---

## Dialogs (shared)
- **Créer les factures** (orders / delivery notes): radio Facture normale (default) · Acompte (pourcentage) and Acompte (montant fixe) disabled "Bientôt"; "n commandes choisies"; buttons **Créer une facture brouillon**, Annuler; result per document (Facture brouillon créée → Ouvrir / refusal + Voir les factures); Réessayer / Fermer. Needs `sales.manage`.
- **Envoyer le devis / la facture par e-mail**: shows "De : {société} via Mosaid", "Réponse à", À (customer's e-mail; if none "Ce client n'a pas d'e-mail sur sa fiche" + checkbox "Enregistrer cette adresse sur la fiche client"), Langue du message (Français / العربية), Message, Objet, Pièce jointe (PDF), "Aperçu de l'e-mail"; **Envoyer** / Annuler / Fermer. Nothing leaves before Envoyer. A draft quote is numbered and marked Envoyé on sending. Refusals: no company e-mail, daily quota, already sending.
- **Créer « Nom »** (quick customer, from the quote's Client field): Nouveau client — name, phone, city, type, Délai de paiement; **Créer et choisir** / Annuler (needs a role allowed to create customers; goes to the Contrôleur).
- **« Fait — et ensuite ? »** panel (kept 10 min, closed by Fermer or the first button): after a quote is confirmed → Créer la facture (if `sales.manage`) · Retour aux devis; after an invoice is confirmed → Envoyer par e-mail · Enregistrer un paiement (if owed and `payments.record`) · Retour aux factures; after a payment → Enregistrer un autre paiement · Envoyer par e-mail · Retour aux factures.

---

## Flows
`Mes clients (rep) --Envoyer au bureau--> Devis (brouillon du représentant) --Confirmer (bureau)--> Commande`
`Devis (Brouillon) --Envoyer par e-mail / Marquer le devis comme Envoyé--> Devis envoyé --Confirmer--> Commande (Bon de commande, BC-…)  [or --Marquer comme refusé--> Refusé] [or --Annuler--> Annulé]`
`Devis --Confirmer (directement depuis Brouillon)--> Commande` (numbers + accepts in one step)
`Commande --Créer une livraison--> Bon de livraison brouillon --Valider (Inventaire)--> stock sort --Bons de livraison à facturer--> Créer une facture --> Facture brouillon`
`Commande --Créer une facture--> Facture brouillon --Confirmer--> Facture comptabilisée (numéro légal, écriture) --Enregistrer un paiement--> Paiement (lettré) --> Payé`
`Facture comptabilisée --Avoir--> Avoir brouillon --Confirmer--> Avoir comptabilisé (retour en stock optionnel)` ; `--Annuler le lettrage--> facture de nouveau due`
`Client en retard --> Relances --Partager / Email / Pause--> relance enregistrée`
`Client --Bloquer le client (credit.manage)--> commandes non confirmables ni livrables --Débloquer--> normal`
`Produit --Ajouter un conditionnement / code-barres--> Conditionnements / Codes-barres d'emballage (lists)`
`Liste de prix --Ajouter une ligne--> règle ; Client › Ventes & achats › Liste de prix / Prix du client --> prix proposé dans Devis (prices.for_line)`
Cross-module jumps:
- Devis: Calculer avec le Calculateur de devis / Ouvrir le calcul / Calculer cette offre → **Calculateur › Calculs**; a won tender's "Créer le devis" → new quote prefilled (Marchés); CRM "Nouveau devis" → this quote form.
- Commande: Créer une livraison → **Inventaire › Livraisons**; smart button Livraison → Inventaire; Factures → Ventes › Factures.
- Facture: Enregistrer un paiement / Paiements → **Comptabilité › Paiements**; Activer la facturation → **Comptabilité › Paramètres**; "Ouvrir la fiche société" → Paramètres › Société; Demander la vérification → **Vérification**.
- Client: Projets → **Projet › Projets** (search by customer); Contacts shows the same form.

---
Counts: ~30 screens (23 live, 6 replica-only stubs/lists, 1 informational empty list), ~165 buttons / links catalogued (incl. dialog buttons and gear items).


---

## Résultats des tests — écrans et fonctions sans tableau

| Écran / fonction | Test |
|---|---|
| Devis (liste) — Liste: lignes + recherche + Nouveau + Exporter | ⚠️ not verified: the test script could not drive this control (expect(locator).toBeVisible() failed Locator: getByRole('button', { name: 'Nouveau' }).first()) |
| Commandes (liste) — Liste: lignes + recherche + Nouveau + Exporter | ⚠️ not verified: the test script could not drive this control (expect(received).toBeGreaterThan(expected) Expected: > 0) |
| Clients (liste) — Liste: lignes + recherche + Nouveau + Exporter | ⚠️ not verified: the test script could not drive this control (expect(locator).toBeVisible() failed Locator: getByRole('button', { name: 'Nouveau' }).first()) |
| Produits (liste) — Liste: lignes + recherche + Nouveau + Exporter | ⚠️ not verified: the test script could not drive this control (expect(locator).toBeVisible() failed Locator: getByRole('button', { name: 'Nouveau' }).first()) |
| Variantes de produit — Liste: lignes + recherche + Nouveau + Exporter | ⚠️ not verified: the test script could not drive this control (expect(locator).toBeVisible() failed Locator: getByRole('button', { name: 'Nouveau' }).first()) |
| Factures clients (liste) — Liste: lignes + recherche + Nouveau + Exporter | ⚠️ not verified: the test script could not drive this control (page.waitForEvent: Timeout 15000ms exceeded while waiting for event "download" =========================== logs =========================== ) |
| Commandes à facturer — Liste: lignes + recherche + Nouveau + Exporter | ⚠️ not verified: the test script could not drive this control (page.waitForEvent: Timeout 15000ms exceeded while waiting for event "download" =========================== logs =========================== ) |
| Bons de livraison à facturer — Liste: lignes + recherche + Nouveau + Exporter | ⚠️ not verified: the test script could not drive this control (page.waitForEvent: Timeout 15000ms exceeded while waiting for event "download" =========================== logs =========================== ) |
| Devis (liste) — Imprimer (sélection) | ✅ |
| Devis (liste) — Onglets Filtrer par état (Brouillon / Envoyé / Accepté / Refusé) | ✅ |
| Devis (liste) — Vues Kanban / Calendrier / Pivot / Graphique | ✅ |
| Clients — onglets — Ventes & achats / Comptabilité / E-mails / Espace client | ⚠️ not verified: the test script could not drive this control (expect(locator).toBeVisible() failed Locator: getByText(/Crédit du client/Limite de crédit/).first()) |
| Clients — onglets — Comptabilité › Limite de crédit (Enregistrer) | ⚠️ not verified: the test script could not drive this control (locator.fill: Timeout 8000ms exceeded. Call log: - waiting for getByLabel(/Limite de crédit/)) |
| Clients — onglets — Espace client › Inviter / Révoquer | — portal off company-wide (banner): invitation form not offered |
| Relances — Partager / Email / Pause / Reprendre | ⚠️ not verified: the test script could not drive this control (locator.click: Timeout 8000ms exceeded. Call log: - waiting for getByRole('button', { name: /Email/ }).first()) |
| À facturer — Créer des factures (sélection de commandes) | ✅ |
| Bons de livraison à facturer — Créer une facture (sélection) | — no posted delivery note without invoice left |
| Ventes incitatives — Liste vide + aide | ✅ |
| Produits — fiche — Nouveau + Enregistrer + Archiver | ⚠️ not verified: the test script could not drive this control (expect(received).toBeTruthy() Received: undefined) |
| Produits — fiche — Onglet Vente: Conditionnements / Codes-barres | ⚠️ not verified: the test script could not drive this control (locator.click: Timeout 8000ms exceeded. Call log: - waiting for getByRole('button', { name: 'Vente', exact: true })) |
| Listes de prix — Nouveau + règle + Archiver | ⚠️ not verified: the test script could not drive this control (locator.click: Timeout 8000ms exceeded. Call log: - waiting for getByRole('button', { name: 'Nouveau', exact: true }).first()) |
| Analyse — Ventes / Vendeurs / Clients (graphique + pivot + Excel) | ⚠️ not verified: the test script could not drive this control (locator.click: Timeout 8000ms exceeded. Call log: - waiting for getByRole('button', { name: /Télécharger en Excel/ }).or(getByText(/Télécha) |
| Configuration — Limites de remise (Enregistrer par ligne) | ⚠️ not verified: the test script could not drive this control (page.waitForTimeout: Test ended.) |
| Configuration — Portée des vendeurs | ⚠️ not verified: the test script could not drive this control (page.goto: Target page, context or browser has been closed) |
| Configuration — Zones de livraison (Ajouter / Enregistrer) | ⚠️ not verified: the test script could not drive this control (page.goto: Target page, context or browser has been closed) |
| Configuration — Alerte de crédit (Enregistrer) | ⚠️ not verified: the test script could not drive this control (page.goto: Target page, context or browser has been closed) |
| Configuration — Unités de mesure (3 écrans) | ⚠️ not verified: the test script could not drive this control (page.goto: Target page, context or browser has been closed) |

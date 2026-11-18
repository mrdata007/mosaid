# Achats (Purchase) — screen catalogue

Odoo 17.0 Enterprise (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (window 1440×900 at 150 %
Windows scaling — see README). Screens + metrics in `replica/screens/achats/` (git-ignored). Shared chrome
(navbar, control panel, search, pager, list/kanban/pivot/graph/calendar/activity anatomy, form, chatter,
dialogs) is in `00-global.md`; this file lists only what is specific to Achats. No company data here (no
supplier names, amounts, numbers). ID prefix: **A-**. Model `purchase.order` unless stated.
Shorthand: `x,y WxH | size/weight/line-height | colour | bg | p | m | b | r`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b (no composer, no PDF-attached dialog, no "Nouveau" on accounting
documents, no bill buttons on POs). Data checks only by `search_count` / narrow `search`.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| A-00 | Top menus (4 dropdowns) | navbar | documented | A-00-* |
| A-01 | Demandes de prix: KPI header, list, search, optional cols, selection bar/Actions/Imprimer, group by Statut, kanban, pivot, graph, calendar, activity | Commandes › Demandes de prix | documented (+metrics) | A-01-* |
| A-02 | Bons de commande list (+ search, optional cols; views = A-01) | Commandes › Bons de commande | documented | A-02-po-list |
| A-03 | RFQ/PO form: Demande de prix, Bon de commande (not received / partly received / received-to-bill / billed), Verrouillé, Annulé; 2 tabs; smart buttons; totals; chatter; gear menu | row | documented (+3 metrics) | A-03-* |
| A-04 | New RFQ form (discarded with ↺) | Nouveau | documented | A-04-new-rfq-form |
| A-05 | Fournisseurs kanban/list + supplier form (Ventes & Achats tab, Plus menu) | Commandes › Fournisseurs | documented (form anatomy = Ventes V-07) | A-05-* |
| A-10 | Produits kanban + search; product form tab **Achat** | Produits › Produits | documented (form anatomy = Ventes V-11) | A-10-* |
| A-11 | Variantes de produit list | Produits › Variantes de produit | documented | A-11-* |
| A-20 | Analyse des achats: graph (default), Mesures, search incl. Comparaison, pivot | Analyse › Achats | documented (+metrics pivot) | A-20-* |
| A-30 | Paramètres (Achats block, all settings) | Configuration › Paramètres | documented | A-30-* |
| A-31 | Listes de prix du fournisseur list + record form | Configuration › Listes de prix du fournisseur | documented | A-31-* |
| A-32 | Attributs de produits (empty) | Configuration › Produits › Attributs | documented | A-32-* |
| A-33 | Catégories de produits | Configuration › Produits › Catégories | documented | A-33-* |
| A-34 | Catégories d'unités de mesure | Configuration › Unités de mesure | documented | A-34-* |
| — | States **Envoyé** (sent) and **À approuver** | — | **not seen**: 0 such orders in this account (sent needs an e-mail; approval is off in Paramètres) |
| — | E-mail composers (Envoyer par email, Envoyer le bon de commande par email, Envoyer le rappel), Imprimer des demandes de prix / print reports, Créer une facture / Créer des factures (fournisseurs), Recevoir les produits, Confirmer la commande, Annuler, Verrouiller / Déverrouiller, Marquer comme brouillon, Écriture des charges à payer, Partager, Historique des achats (line icon), bookmark icon, tile clicks, star | — | **not opened** (protocol §1.3/§1.3b: composers, bills, workflow writes, unknown buttons) → trial |
| — | Receipt (Reçu smart button → Inventaire), vendor bill (Factures fournisseurs smart button → Comptabilité C-21) | — | not opened here (belong to Inventaire / Comptabilité catalogues) |
| — | Config record forms (attribute, category, UoM category); phone width | — | not opened (time / README screen limit) |

## AI-data note

Purchase orders with attachments: **0** (`ir.attachment` with `res_model = purchase.order`: 0 records, 0
distinct orders). Counted with `search_count` / `read_group`, nothing opened.
State spread (counts only, for test-data planning): draft (Demande de prix) 47 · sent 0 · to approve 0 ·
purchase (Bon de commande) ~3.9k · done (Verrouillé) 1 · cancel (Annulé) 49. Receipt status: pending ~2.8k,
partial 46, full ~1k. Billing status: nothing to bill ~2.9k, to bill ~1.1k, fully billed 17.

---

## A-00 Top menus

Navbar sections: **Commandes** · **Produits** · **Analyse** · **Configuration** (all dropdowns except Analyse,
which has one item). Anatomy = G-07.

| Menu | Items (exact order) |
|---|---|
| Commandes | Demandes de prix · Bons de commande · Fournisseurs |
| Produits | Produits · Variantes de produit |
| Analyse | Achats |
| Configuration | Paramètres · Listes de prix du fournisseur · `#`Produits · Attributs de produits · Catégories de produits · `#`Unités de mesure · Catégories d'unités de mesure |

Default screen of the app = Demandes de prix (list).

---

## A-01 Demandes de prix — `A-01-rfq-list.jpg` (+ `A-01-rfq-list.metrics.json`), `A-01-search-dropdown.jpg`, `A-01-optional-columns.jpg`, `A-01-selection-bar.jpg`, `A-01-selection-actions-menu.jpg`, `A-01-group-by-statut.jpg`, `A-01-kanban.jpg`, `A-01-pivot.jpg`, `A-01-graph.jpg`, `A-01-calendar.jpg`, `A-01-activity-empty.jpg`

Action 460. Control panel: **Nouveau** (primary) · title **Demandes de prix** + gear · search · pager `1-80 / N` ·
views **List · Kanban · Pivot · Graphique · Calendrier · Activity** (6 buttons, active = teal outline
`#017e84` on `#e6f2f3`). Default facet: none (shows every order, all states).
Note: an onboarding **tour pointer** (purple droplet, `.o_tour_pointer`, bouncing) sits under the Nouveau
button — part of Odoo's purchase tour, not of the page.

### KPI header (`.o_purchase_dashboard`, list and kanban only — not on pivot/graph/calendar/activity)

Block 0,103 1265×207, bg white, p 24px 16px, bottom border 1px `#d8dadd`. One row, two halves (gap 16):
- **Left (x 16, 495 wide)**: two CSS-grid rows (gap 24 = `gap-4`), each: row label (62 wide, 14/400, p 8px 0,
  wraps on 3 lines) + 3 equal tiles (133×79, gap ~5).
  - Row 1 label **Toutes les demandes de prix**: tiles are **primary buttons** (bg `#714b67`, white, p 5px 10px,
    text-transform capitalize): number 21/400/31.5 on top, caption 14/400 below — **À envoyer** · **En attente**
    · **En retard** (rendered "À Envoyer / En Attente / En Retard" because of capitalize).
  - Row 2 label **Mes demandes de prix**: tiles are **btn-light** (bg `#f9fafb`, text `#374151`, r 4px), number only,
    centred, inner p 8px.
  - Clicking a tile filters the list (not clicked: it is a plain filter, but not needed).
- **Right (x 648, 600 wide)**: 2×2 stat grid (gap 8). Each cell: label 136 wide (14/400, right-aligned, wraps)
  + value box 109–136×75 bg `#f9fafb`, p 8px 0, value centred 14/400. Labels: **Valeur moyenne de la commande** ·
  **Acheté ces 7 derniers jours** · **Délai pour les achats** (value "N Jours") · **Demandes de prix envoyées les
  7 derniers jours**.

### List

Columns at 1280 (default set): ☐ 41 · ☆ priority 27 · **Référence** 84 · **Fournisseur** 356 (flex) ·
**Acheteur** 80 (avatar 24×24 r 4 + name, ellipsis) · **Échéance de commande** 175 · **Activités** 63 ·
**Document d'origine** 148 · **Total** 114 (right) · **Statut** 131 · optional toggle 32. Row h 41, header h 40
(14/500 `#111827`).
- Row decorations: **draft rows (Demande de prix) are teal `#0180a5`** (whole row, text-info); confirmed rows
  normal `#374151` with **Référence and Total bold 500**.
- Échéance de commande = remaining-days widget: overdue → **red `#d23f3a` 14/500 "il y a N jours"**; empty on
  confirmed orders.
- Statut badges (pill 12/500/13.2, p 3px 9.84px, r 800px, white text): **Demande de prix** `#17a2b8` (info) ·
  **Bon de commande** `#28a745` (success) · (Verrouillé, Annulé seen only as group names here).
- Star (priority) 18.9px, `#374151` at 76 % opacity (clicking it writes — not clicked).
- Footer: sum under **Total** only.

**Search — Filtres**: Mes achats · Favoris — Demandes de prix — Bons de commande · À approuver — Date de la
commande ▸ · Demandes de prix en brouillon · Demandes de prix en attente · Demandes de prix en retard —
Avertissements — Ajouter un filtre personnalisé.
**Regrouper par**: Fournisseur · Responsable des achats · Date de la commande ▸ — Ajouter un groupe
personnalisé (select: Acheteur, Adresse de dropshipping, Arrivée, Arrivée prévue, Conditions de paiement, Créé
le, Créé par, Date calendrier de début, Date de confirmation, Devise, Document d'origine, Emplacement associé à
l'incoterm, Factures fournisseurs, Fournisseur, Groupe d'approvisionnement, Incoterm, Jeton de sécurité, Livrer
à, Mis à jour le, Mis à jour par, Nombre de factures, Position fiscale, Priorité, Rappel confirmé, Réception
confirmée, Réceptions, Référence de commande, Référence fournisseur, Société, Statut, Statut de facturation,
Statut de la réception, Échéance de commande). **Favoris**: Enregistrer la recherche actuelle ▸.

**Optional columns**: ☑ Priorité · ☐ Référence fournisseur · ☑ Acheteur · ☑ Échéance de commande · ☑ Activités ·
☑ Document d'origine · ☐ Hors taxes · ☑ Total · ☑ Statut · ☐ Statut de facturation — Ajouter un champ
personnalisé.

**Selection mode** (1 row ticked): search replaced by **`1 sélectionné(s)` ×** (teal pill, 149×32) ·
**Créer des factures** (secondary — never clicked, creates bills) · **🖨 Imprimer** · **⚙ Actions**. Selected row
bg light teal, bottom border `#bcd4d9`; checkbox filled `#017e84` with 4px `rgba(230,242,243,.25)` ring.
Imprimer ▸ **Bon de commande · Demande de prix**. Actions ▸ ⤒ Exporter · ⧉ Dupliquer · 🗑 Supprimer ·
Écriture des charges à payer · Créer des factures fournisseurs (nothing clicked).

**Grouped by Statut**: groups in this order **Annulé (N) · Verrouillé (N) · Demande de prix (N) · Bon de
commande (N)**, group rows show sum under Total, grand total row bold at bottom; header columns spread evenly
(Référence becomes centred-ish wide column). Pager becomes `1-4 / 4`.

### Other views

- **Kanban** (KPI header kept): 3 columns of cards 400×75 (m 4px 8px). Card: ☆ + **supplier** 15.4/500
  `#111827` left, **total** 14/700 right; bottom line: reference + order date (14/400) + activity clock; status
  badge bottom-right 10.5/400 p 2.6px 8.6px — **Bon de commande filled `#714b67` white**, **Demande de prix
  outline grey** (white bg, dark text, 1px border).
- **Pivot**: no KPI header, no Nouveau, no pager. Toolbar: **Mesures ▾** (primary) · **Insérer dans feuille de
  calcul** · ⇄ flip · ✥ expand · ⤓ download. Default: rows = Fournisseur, column = Total, measures **Nombre** +
  **Total**. Mesures list: Montant hors taxes · Nombre de factures · Taux de change · Taxes · Total · Nombre.
- **Graphique**: same toolbar + bar/line/pie + stacked + sort asc/desc; default bar chart of Total by
  Fournisseur (single blue series, legend "Total", x labels rotated 45°).
- **Calendrier**: by order deadline; toolbar ← → · **Semaine ▾** · **Aujourd'hui** · "<mois année>" + "Semaine
  N" chip; side panel 210 wide on the right (mini-month + filter **Fournisseur** with a coloured checkbox per
  supplier). Events 11.9px text, pastel bg per supplier, r 3px, 1px border in a darker tint.
- **Activity**: columns Email · Appeler · Réunion · À faire · Rappel · Télécharger un document · Demander une
  signature · Approuver; empty body + teal **+ Planifier une activité** link (not clicked).

---

## A-02 Bons de commande — `A-02-po-list.jpg`

Action 461, same model; domain = confirmed orders (Bon de commande + Verrouillé). Control panel identical to A-01
(Nouveau · title **Bons de commande** + gear · pager · same 6 views) but **no KPI header** — the list starts
right under the control panel (header row y 103). The list is wider than the screen: a **horizontal scrollbar**
shows at the bottom.
Columns: ☐ 41 · ☆ 27 · **Référence** 84 (bold) · **Date de confirmation** 156 (date-time) · **Fournisseur** 216 ·
**Acheteur** 80 · **Activités** 63 · **Document d'origine** 148 · **Total** 122 (bold) · **Statut de
facturation** 152 · **Arrivée prévue** 146 (date-time) · opt 32.
Statut de facturation badge seen on page 1: **Rien à facturer** = pill 12/500, bg `#d8dadd`, dark text (other
values À facturer / Entièrement facturé not on page 1).
Search **Filtres**: Mes commandes · Favoris — Non confirmé — Factures en attente · Factures reçues — Date de la
commande ▸ — Avertissements — Ajouter un filtre personnalisé. **Regrouper par** and custom group list = A-01.
List title gear: Importer des enregistrements · Tout exporter · Connaissances · Feuille de calcul (none clicked).

---

## A-03 RFQ / PO form — `A-03-*.jpg` (+ metrics `A-03-rfq-draft`, `A-03-po-purchase`, `A-03-po-billed`)

Breadcrumb `Demandes de prix / <ref>` or `Bons de commande / <ref>` + gear; right: **bookmark icon** (40×33,
not clicked) + pager. Smart buttons sit in the control-panel centre (h 33, 1px `#d8dadd`, joined: first r 4px 0 0
4px, next m-left -1px r 0 4px 4px 0): icon 21px `#714b67`, label 12/400 + value 12/500 `#714b67` stacked.

Statusbar (h 32): left = action buttons (primary `#714b67` white, secondary `#e7e9ed`, 14/500, p 5px 10px, r 4,
gap 4); right = arrow steps **Demande de prix › Envoyé › Bon de commande** (+ **Verrouillé** or **Annulé** as a
4th step in that state). Current step = teal outline `#017e84`, bg `#e6f2f3`, 14/500 `#111827`.

| State (how seen) | Buttons (primary = *) | Smart buttons | Line columns |
|---|---|---|---|
| Demande de prix (draft) | *Envoyer par email · *Imprimer des demandes de prix · Confirmer la commande · Annuler | none | Produit · Description · Quantité · UdM · Qté de conditionnements · Conditionnement · Prix unitaire · ↺ · Taxes · Hors taxes · 🗑 |
| New (Nouveau, discarded with ↺) | same as draft | none | same, empty; title **New**; Fournisseur input focused, placeholder "Nom, numéro de TVA, email ou référence"; Échéance de commande = now; ☁ / ↺ icons beside the breadcrumb gear |
| Bon de commande, nothing received | *Recevoir les produits · Envoyer le bon de commande par email · Créer une facture · Annuler · Verrouiller | 🚚 **Reçu N** | + **Reçu** · **Facturé** after Quantité |
| Bon de commande, partly received | *Recevoir les produits · *Créer une facture · Envoyer le bon de commande par email · Annuler · Verrouiller | Reçu N | idem |
| Bon de commande, all received, to bill | *Créer une facture · Envoyer le bon de commande par email · Annuler · Verrouiller | Reçu N | idem |
| Bon de commande, fully billed | Envoyer le bon de commande par email · Créer une facture · Annuler · Verrouiller (none primary) | ✎ **Factures fournisseurs N** · Reçu N | idem |
| Verrouillé (done) | *Recevoir les produits · *Créer une facture · Déverrouiller | Reçu N | idem, read-only (no 🗑, no handles) |
| Annulé | Marquer comme brouillon | Reçu N | draft column set |

Sheet (white, 1px `#d8dadd`, r 4, p 24): subtitle **Demande de prix** / **Bon de commande** (14/500 `#111827`),
then ☆ (33.6px, 76 % opacity) + reference 33.6/500/40.3. Two field columns (labels 14/500 `#111827`, values at
x 207 and x 799/814):

| Left | Right (draft) | Right (confirmed) |
|---|---|---|
| Fournisseur ? (many2one; teal link when confirmed) | Échéance de commande ? (datetime) | Date de confirmation (datetime, ro) |
| Référence fournisseur ? (char) | Arrivée prévue ? (datetime) + teal text **"Aucune donnée sur la fiabilité des livraisons"** (on-time-rate widget) | Arrivée prévue ? |
| | ☐ Demande de confirmation (checkbox 14×14) | (shown only while nothing received) |
| | Livrer à ? (many2one) | Livrer à ? (teal link) · **Arrivée ?** (datetime, once something was received) |

Notebook tabs: **Produits** · **Autres informations** (active tab: border on top/sides, 14/400 `#111827`; inactive
1px `#d8dadd`; p 8px 16px).
- Produits: editable list (rows 59–80 tall because Produit/Description wrap); ⠿ handle; teal **↺ "Historique des
  achats"** icon button before Taxes (29×22, not clicked); Taxes = tag pills (13px, bg `#e6dddd`, text `#3c3c3c`,
  r 800, p 3.25px 10.66px); 🗑 per row. Links under rows: **Ajouter un produit · Ajouter une section · Ajouter
  une note · Catalogue** (teal 14px; Catalogue after a wider gap). Under the list: left = notes placeholder
  **"Définissez vos conditions générales…"**; right = totals block (294 wide, border-top 1px, p 0 16px):
  `Montant hors taxes:` (value 700) · `TVA 20%:` · `Total:` (value ~18px/700, rule above).
- Autres informations: left **Acheteur** (many2one avatar user) · **Document d'origine ?** (char) · **Incoterm ?**
  (many2one) · **Emplacement associé à l'incoterm** (char); right **Statut de la réception** (selection ro) ·
  **Statut de facturation** (selection ro) · **Conditions de paiement** (many2one) · **Position fiscale** (many2one).

Record gear: Imprimer ▸ (Bon de commande · Demande de prix) · Dupliquer · Supprimer · Écriture des charges à
payer · Partager · Créer des factures fournisseurs · Envoyer le rappel (nothing clicked).
Chatter (below the sheet, = G-22): **Envoyer un message** (primary) · Note · WhatsApp · Activités | 🔍 · 📎 · 👤 N ·
Suivre. Date separator centred between rules; tracking line "Demande de prix → **Bon de commande** *(Statut)*";
creation message "Bon de commande créé".

---

## A-05 Fournisseurs — `A-05-fournisseurs-kanban.jpg`, `A-05-fournisseurs-list.jpg`, `A-05-supplier-form.jpg`, `A-05-supplier-form-plus-menu.jpg`

Action 261 (`res.partner`) = same action as Comptabilité › Fournisseurs (C-18); default facet **Factures
fournisseurs**. Views **Kanban (default) · List**. Kanban card 400×~110: avatar / building placeholder (96 wide)
left, name 14/700, city, e-mail, a teal **🗎 N** count, activity clock bottom-right. List: ☐ · Nom 334 ·
Téléphone 158 · Email 321 · Vendeur 99 · Activités 85 · Ville 128 · Pays 66 · opt.
Supplier form = contact form (Ventes V-07); smart buttons **Réunions · Opportunités · Ventes · Achats N** + **Plus
▾** (Taux de livraisons dans les temps "Pas encore de données" · Facturé · Factures fournisseurs N · Grand livre
des partenaires · Documents N). Tabs: Contacts & Adresses · Ventes & Achats · Comptabilité · Notes internes.
**Ventes & Achats**: `VENTE` Vendeur · Conditions de paiement · Mode de livraison — `ACHATS` Acheteur · Conditions
de paiement · **Rappel de réception** — `POINT DE VENTE` Code-barres — `INFORMATION FISCALE` Position fiscale —
`DIVERS` ID de la société · Référence · Secteur d'activité · Politiques SLA (tags).

## A-10 / A-11 Produits, Variantes — `A-10-produits-kanban.jpg`, `A-10-produits-search.jpg`, `A-10-product-form-tab-achat.jpg`, `A-11-variantes-list.jpg`

Produits (action 458, `product.template`): default facet **Peut être acheté**; views Kanban (default) · List ·
Activity; pager `1-80 / 10000+`. Kanban card: image placeholder, name 14/700, "Prix : x DH", ☆ top-right.
Filtres: Interventions · Produits — Disponible dans le PdV · Peut être vendu · Peut être acheté · Peut être
inséré dans une note de frais — Favoris — Avertissements — Archivé — custom. Regrouper par: Type de produit ·
Catégorie de produit · Catégorie de produit du PdV — custom.
Product form = Ventes V-11 (buttons Réapprovisionner · Imprimer les étiquettes; smart buttons Documents ·
Entrée/Sortie · Nomenclature · Stratégies de rangement · Plus ▾; tabs Informations générales · Attributs &
Variantes · **Achat** · Inventaire · Comptabilité). **Achat** tab: vendor list (Fournisseur · Prix · Délai de
livraison; ⠿, 🗑, "Ajouter une ligne"), then `FACTURES FOURNISSEURS` Taxes fournisseur (tags with ×) · Politique de
contrôle (radio: Sur base des quantités commandés / Sur base des quantités reçues) and `DESCRIPTION DES ACHATS`
(html, placeholder "Cette note est ajoutée aux bons de commande.", teal **FR** language button).
Variantes (action 459, `product.product`): facet Peut être acheté; views List (default) · Kanban · Activity;
columns ☐ · ☆ · Référence interne 279 · Nom 295 · Valeurs de la variante 155 · Prix de vente 95 · Coût 94 · En
stock 94 · Prévu 94 · Unité 57 · opt.

## A-20 Analyse des achats — `A-20-analyse-graph.jpg`, `A-20-analyse-mesures.jpg`, `A-20-analyse-search.jpg`, `A-20-analyse-pivot.jpg` (+ metrics `A-20-analyse-pivot`)

Action 470 (`purchase.report`). Title **Analyse des achats** + gear; no Nouveau, no pager; views **Graphique
(default) · Tableau croisé dynamique**. Default facet: **Bons de commande *ou* Date de confirmation: <mois année>**.
Graph: **line chart** by Date de confirmation (labels rotated ~45°), measure **Total hors taxes**, one blue
series with markers; toolbar Mesures ▾ · Insérer dans feuille de calcul · bar / line (active) / pie · stacked
(active) · cumulative · sort desc / asc.
Mesures: # de lignes · Coût moyen · Jours pour confirmer · Jours pour recevoir · Poids brut · Qté à facturer ·
Qté commandée · Qté facturée · Qté reçue · Total · Total hors taxes (✓) · Volume — Nombre.
Search: **Filtres** Demandes de prix · Bons de commande — Date de confirmation (period) · Date de la commande ▸ ·
Date de confirmation ▸ — custom. **Regrouper par** Fournisseur · Pays du fournisseur · Responsable des achats ·
Produit · Catégorie de produits · Statut — Date de la commande ▸ · Date de confirmation ▸ — custom.
**Comparaison** (4th column, half-circle icon): two "Date de confirmation: …" options (previous period / previous
year, truncated). Favoris.
Pivot: rows = Catégorie de produits, column header **Total**, measures **Nombre · Ordre · Total hors taxes ·
Total**; corner cell bg `#f9fafb`; Total row 14/500 on `#f9fafb`; child rows indented (p-left 35px), ⊞/⊟ icons.

## A-30 Paramètres — `A-30-parametres-top.jpg`, `A-30-parametres-bottom.jpg`

Settings anatomy = global (Enregistrer / Ignorer; left app list 217 wide, **Achats** selected: bg `#e6f2f3`, 2px
teal inset bar, 13/400). Section headers 15/500 on `#e7e9ed` (p 11.2px 16px 11.2px 32px). Setting box 472 wide:
checkbox pane 24 wide + label 14/500 + help 14/400 at 76 % opacity; teal "→ link" under some.
- **Commandes**: Approbation du bon de commande (off) · Verrouiller les commandes confirmées (off) ·
  Avertissements (off) · Conventions d'achat ? (off) · Rappel de réception (on).
- **Facturation**: Contrôle des factures ? (radio Quantités commandées / **Quantités reçues**) · Correspondance à
  trois voies ? (off).
- **Produits**: Variantes ? (on, "→ Attributs") · Grille d'entrée des variantes (off) · Conditionnements de
  produits (on) · Unités de mesure ? (on, "→ Unités de Mesure").
- **Logistique**: Dropshipping ? (off).
Nothing ticked or saved.

## A-31…A-34 Configuration lists

- **A-31 Listes de prix du fournisseur** (action 162, `product.supplierinfo`): facet **Produits actifs**; views List
  · Kanban; ☐ · ⠿ · Fournisseur 333 · Produit 505 · Prix 132 · Délai de livraison 188 · opt. Record form (looked
  only): `FOURNISSEUR` Fournisseur · Nom du produit du fournisseur ? · Code du produit du fournisseur ? · Délai de
  livraison ? (integer + "jours") | `LISTE DE PRIX` Produit · Variante de produit ? · Quantité ? (+ teal UoM) ·
  Prix unitaire ? · Validité ? ("… au …") · Remise (%) · Société. No chatter.
- **A-32 Attributs** (action 157): **empty** — header Attribut · Type d'affichage · Mode de création des
  variantes, 4 blank rows, no helper, no pager, no view switcher.
- **A-33 Catégories de produits** (action 158): one column Catégorie de produit (full path), pager, no switcher.
- **A-34 Catégories d'unités de mesure** (action 88): Catégories d'unités de mesure 443 · UdM 764 (tag pills; the
  reference unit pill is **teal-filled**, others grey).

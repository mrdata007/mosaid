# Inventaire (Inventory) — screen catalogue

Odoo 17.0 Enterprise (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (window 1440×900 at 150 %
Windows scaling — see README). Screens + metrics in `replica/screens/inventaire/` (git-ignored). Shared chrome
(navbar, control panel, search, pager, list/kanban/pivot/graph/calendar/activity anatomy, form, chatter,
dialogs) is in `00-global.md`; this file lists only what is specific to Inventaire. No company data here (no
partner / warehouse / product names, amounts, references). Warehouses are written `<Entrepôt 1>` (main) and
`<Entrepôt 2>`. ID prefix: **I-**. Main model `stock.picking` ("transfert") unless stated.
Shorthand: `x,y WxH | size/weight/line-height | colour | bg | p | m | b | r`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b. Never clicked: Valider, Vérifier la disponibilité, Marquer comme à
faire, Annuler, Annuler la réservation, Rebut, Retourner, Imprimer, Imprimer les étiquettes, Appliquer,
Réapprovisionner, Mettre à jour la quantité, Déverrouiller, any write. Data checks only by `search_count` /
`read_group` / `search_read` of ids.

**Incidents: none.** Observations: (1) opening *Réassort* made Odoo create its own manual orderpoint suggestion (1
record, see I-22); (2) a hash URL typed from a form opened a *new* delivery form, discarded with ↺, nothing saved
(I-14). End-of-session check (records created / written today): stock.picking, stock.move, stock.move.line,
stock.quant, stock.scrap, stock.location, stock.warehouse, stock.picking.type, product.template, purchase.order,
mrp.production, stock.valuation.layer all **0 / 0**; stock.warehouse.orderpoint 1 / 1 (observation 1).
Tip for the next run: always put `view_type=list` (or a record `id`) in hash URLs; going from a form to `#action=N`
alone keeps `view_type=form` and opens a new record.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| I-00 | Top menus (menu tree) | navbar | documented | — (tree read from the menu service) |
| I-01 | Vue d'ensemble: operation-type cards, card ⋮ menu, search | Vue d'ensemble | documented (+metrics) | I-01-* |
| I-10 | Réceptions: list, search, optional cols, selection bar/Imprimer/Actions, kanban, calendar, activity | Opérations › Transferts › Réceptions | documented (+metrics) | I-10-* |
| I-11 | Transfer form: Brouillon, Prêt, Fait, Annulé (receipt + delivery variants); 3 tabs; gear; chatter | row | documented (+2 metrics) | I-11-* |
| I-12 | Detailed operations: line dialog "Ouvrir : Mouvement de stock" + "Opérations détaillées" list | line ☰ icon / smart button | documented (+metrics dialog) | I-12-* |
| I-13 | Prévision de Stock (forecast report from a line) | line 📈 icon | documented | I-13-* |
| I-14 | New delivery form (opened by accident by a URL, discarded with ↺ — nothing saved, count checked) | — | documented | I-14-new-delivery-form |
| I-15 | Livraisons list (views/search = I-10) | Opérations › Transferts › Livraisons | documented | I-15-livraisons-list |
| I-16 | Interne — empty state with sample data | Opérations › Transferts › Interne | documented | I-16-interne-empty |
| I-17 | Fabrications (mrp.production list) | Opérations › Transferts › Fabrications | documented (list only) | I-17-fabrications-list |
| I-20 | Ajustements de stock (quant inventory mode): list, search, optional cols | Opérations › Ajustements › Ajustements de stock | documented (+metrics) | I-20-* |
| I-21 | Rebut: empty state + new scrap form (discarded) | Opérations › Ajustements › Rebut | documented | I-21-* |
| I-22 | Réassort (orderpoints, search panel) | Opérations › Approvisionnement › Réassort | documented (+metrics) — see observation | I-22-reassort-list |
| I-30 | Produits kanban | Produits › Produits | documented | I-30-produits-kanban |
| I-31 | Product form (storable): smart buttons, Plus menu, tab **Inventaire** | row | documented (+metrics) | I-31-* |
| I-32 | Variantes de produit list | Produits › Variantes de produit | documented (= A-11) | I-32-variantes-list |
| I-40 | Analyse › Stock (product stock report, search panel) | Analyse › Stock | documented (+metrics) | I-40-analyse-stock |
| I-41 | Analyse › Emplacements = **stock quant list** + pivot + graph | Analyse › Emplacements | documented | I-41-* |
| I-42 | Historique des déplacements (move lines) | Analyse › Historique des déplacements | documented | I-42-historique-list |
| I-43 | Vieillissement de l'inventaire (pivot) | Analyse › Vieillissement de l'inventaire | documented | I-43-vieillissement-pivot |
| I-44 | Performance / Analyse d'entrepôt (empty graph + pivot) | Analyse › Performance | documented | I-44-* |
| I-50 | Paramètres (Inventaire block, every setting) | Configuration › Paramètres | documented | I-50-* |
| I-51 | Entrepôts list + warehouse form | Configuration › Entrepôts | documented | I-51-* |
| I-52 | Emplacements list + location form | Configuration › Emplacements | documented | I-52-* |
| I-53 | Types d'opérations list + form (3 tabs) | Configuration › Types d'opérations | documented | I-53-* |
| I-54 | Stratégies de rangement (empty) | Configuration › Stratégies de rangement | documented | I-54-* |
| I-55 | Conditionnements de produits list | Configuration › Conditionnements de produits | documented | I-55-* |
| I-56 | Règles de réassort (empty, facet Automatique) | Configuration › Règles de réassort | documented | I-56-* |
| I-57 | Modes d'expédition list | Configuration › Modes d'expédition | documented | I-57-* |
| — | Catégories de produits, Attributs, Catégories UdM | Configuration | = Achats A-33 / A-32 / A-34 (same actions 158 / 157 / 88), not redone | — |
| — | State **En attente** (waiting) on a transfer | — | **not seen**: 0 transfers in that state (badge colour seen in sample data only) | — |
| — | Valider, Vérifier la disponibilité, Marquer comme à faire, Annuler, Annuler la réservation, Retourner, Rebut (gear), Verrouiller/Déverrouiller, Imprimer / Imprimer les étiquettes, Appliquer / Appliquer à tout / Copier / Effacer, Réapprovisionner, Mettre (la) quantité à jour, Stock à date, Commander une fois / Automatiser / Reporter, ✎ Ajustement de stock, Historique row buttons, ⋮ card colour swatches, settings ticks | — | **not clicked** (writes, wizards or unknown buttons → trial) | — |
| — | MO form (Fabrication), lot/serial screens (Lots off), packages (Colis off), batch transfers (off), multi-step routes (off) | — | not opened: other app / feature not enabled | — |
| — | Phone width | — | not captured (README screen limit) | — |

## AI-data note (counts only)

`stock.picking`: 5 549 — draft 5 · assigned (Prêt) 3 000 · done 1 860 · cancel 684 · **no waiting / confirmed
("En attente")**. By type code: incoming 4 634 · outgoing 915 · internal 0 · manufacturing 0.
Internal quants 7 · scrap 0 · move lines ~16k · reordering rules 0 · MOs 7 · lots/serials 0 · putaway rules 0 ·
packagings 4 · carriers 1 · valuation layers ~5k.

---

## I-00 Top menus

Navbar sections: **Vue d'ensemble** (direct link) · **Opérations** · **Produits** · **Analyse** · **Configuration**.
Anatomy = G-07 (`#` = section header in the dropdown).

| Menu | Items (exact order) |
|---|---|
| Vue d'ensemble | (no dropdown) → Aperçu du stock |
| Opérations | `#`Transferts · Réceptions · Livraisons · Interne · Fabrications · `#`Ajustements · Ajustements de stock · Rebut · `#`Approvisionnement · Réassort |
| Produits | Produits · Variantes de produit |
| Analyse | Stock · Emplacements · Historique des déplacements · Vieillissement de l'inventaire · Performance |
| Configuration | Paramètres · `#`Gestion de l'entrepôt · Entrepôts · Emplacements · Types d'opérations · Stratégies de rangement · `#`Produits · Catégories de produits · Attributs · Conditionnements de produits · Règles de réassort · `#`Unités de mesure · Catégories UdM · `#`Livraison · Modes d'expédition |

Default screen of the app = Vue d'ensemble (Aperçu du stock kanban).

---

## I-01 Vue d'ensemble (Aperçu du stock) — `I-01-vue-ensemble.jpg` (+ metrics), `I-01-card-menu.jpg`, `I-01-search-dropdown.jpg`

Action 531, model `stock.picking.type`, kanban only (no view switcher, no Nouveau). Control panel: title **Aperçu
du stock** + gear · search · pager `1-11 / 11`. An onboarding tour droplet (`.o_tour_pointer`) shows under the first
card's button (not part of the page).
- Grid: renderer bg `#f9fafb`, p 8; **3 columns** of cards 400×158 (m 4px 8px). 11 cards in this order:
  Réceptions · Transferts internes · Livraisons · Retours · Manufacturing (all `<Entrepôt 1>`), then Réceptions ·
  Transferts internes · Livraisons · Retours (`<Entrepôt 2>`), then Commandes du PdV × 2 (one per warehouse).
- Card inner: bg white, 1px `#d8dadd`, p 8px 16px, no radius. **Colour bar** = `::after` 3px wide on the left edge,
  full height, from the operation type's colour: color 0 none · 1 `#ee2d2d` (red) · 2 `#dc8534` (orange) ·
  3 `#e8bb1d` (yellow) · 4 `#5794dd` (blue). Here: main-warehouse types none, Manufacturing red, `<Entrepôt 2>` types
  orange, PdV yellow / blue.
- Header: **type name** 16/500/24 teal `#017e84` (link → that type's transfers), warehouse name 14/400 `#374151`
  under it; **⋮** button top-right (37×39, no caret).
- Body (2 columns, col-6 each): left = primary button **"N À traiter"** (bg `#714b67`, white 14/500, p 5px 10px, r 4,
  h 32); right = teal links 14/400 stacked: **N En retard** · **N Reliquats** (only those with a count > 0; Odoo also
  has "N En attente", none here).
- **⋮ menu** (dropdown 401×238, white, 1px `#d8dadd`, r 4, shadow `0 4.8px 16px rgba(0,0,0,.1)`): two columns —
  `Vue` (header 15.4/500 `#111827`) **Tous · Prêt · En attente · Opérations** | **Nouveau** (teal header link);
  below a rule: 12 colour swatches (2 rows of 6, first = "no colour" white with red slash) | **Configuration** link.
  Nothing clicked inside (swatches write the colour).
- Search: Filtres **Archivé** — Ajouter un filtre personnalisé; Regrouper par **Type d'opération · Entrepôt** —
  custom group (long field list); Favoris.

## I-10 Réceptions — `I-10-receptions-list.jpg` (+ metrics), `I-10-search-dropdown.jpg`, `I-10-optional-columns.jpg`, `I-10-selection-bar.jpg`, `I-10-selection-actions-menu.jpg`, `I-10-kanban.jpg`, `I-10-calendar.jpg`, `I-10-activity.jpg`

Action 999 (`stock.picking`), default facet **Réceptions** (filter). Control panel: **Nouveau** · title + gear ·
search · pager `1-80 / N` · views **List · Kanban · Calendar · Activity**. The same list/form serves Livraisons
(1000, facet **Livraisons**), Interne (1001, facet **Interne**), and the overview card links.
- List columns at 1280: ☐ 41 · ☆ priority 31 · **Référence** 124 (bold 500) · **De** 151 · **Vers** 151 · **Contact**
  325 · **Date planifiée** 126 · **Document d'origine** 194 · **Statut** 78 · opt toggle. Row h 40, header h 40.
- Date planifiée: overdue → red `#d23f3a` 14/400 (date only); empty for done / cancelled transfers.
- Statut badges (pill 12/500/13.2, p 3px 9.84px, r 800, white text): **Brouillon** grey · **En attente**
  `#e99d00` with **black** text (warning, seen in sample data) · **Prêt** `#17a2b8` (info) · **Fait** `#28a745`
  (success) · **Annulé** `#d44c59` (danger).
- Livraisons list: same but De 90 · Vers 165 · Contact 376 · Date planifiée 137 · Doc 187 · Statut 85.
- **Filtres**: À faire · Mes transferts · Favoris — Brouillon · En attente · Prêt — Réceptions · Livraisons ·
  Interne — En retard · Problèmes de planification — Reliquats — Avertissements — Ajouter un filtre personnalisé.
  (The dropdown is taller than the screen: it has its own scrollbar.)
- **Regrouper par**: Statut · Date prévue ▸ · Document d'origine · Type d'opération — custom (Assigner un
  propriétaire, Bon de commande, Commande PdV, Contact, Créé le, Créé par, Date de création, Date du transfert, Date
  limite, Date planifiée, Document d'origine, Emplacement d'origine, Emplacement de destination, Est en retard, Est
  verrouillé, Groupe d'approvisionnement, Imprimé, Mis à jour le/par, Politique d'expédition, Priorité, Reliquat
  de, Responsable, Retour de, Référence, Référence de suivi, Session du PdV, Société, Statut, Transporteur, Type
  d'opération). Favoris: Enregistrer la recherche actuelle ▸.
- **Optional columns**: ☑ Priorité · ☑ De · ☑ Vers · ☑ Contact · ☐ Responsable · ☑ Date planifiée · ☐ Disponibilité
  des produits · ☐ Date limite · ☐ Date effective · ☑ Document d'origine · ☐ Reliquat de · ☐ Référence de suivi ·
  ☐ Transporteur · ☐ Destination · ☐ Poids · ☐ Poids pour l'expédition · ☐ Type d'opération · ☑ Statut — Ajouter
  un champ personnalisé. (Menu scrolls too.)
- **Selection** (1 row): `1 sélectionné(s) ×` · **Annuler la réservation** · **Vérifier la disponibilité** ·
  🖨 **Imprimer** · ⚙ **Actions** (all secondary). Imprimer ▸ Opérations de picking · Bon de livraison · Bon de
  retour. Actions ▸ Exporter · Dupliquer · Supprimer · Envoyer un email · Valider · Annuler la réservation.
  Nothing clicked inside.
- **Kanban**: 3 columns, card 400×72 (m 4px 8px): ☆ + **reference** 15.4/500 `#111827`; right: teal 🖥
  (`fa-desktop` button, 14px `#017e84`) + **state badge** 10.5/400 p 2.6px 8.6px, square corners (Fait `#28a745`,
  Annulé `#d44c59`, **Prêt `#714b67`** — purple in kanban, teal in list); 2nd line: contact name + activity clock,
  date dd/mm/yyyy right-aligned.
- **Calendar**: by Date planifiée; toolbar ← → · Semaine ▾ · Aujourd'hui · "mois année" + "Semaine N" chip; side panel
  (mini month + filter **Contact** with a coloured checkbox per contact); events show time + reference in pastel.
- **Activity**: columns Email · Appeler · Réunion · À faire · Rappel · Télécharger un document · Demander une
  signature · Approuver; rows = transfers (reference + date-time).

## I-11 Transfer (picking) form — `I-11-picking-ready-top.jpg` (+ metrics `I-11-picking-ready`), `I-11-picking-draft-top.jpg`, `I-11-picking-done-top.jpg` (+ metrics), `I-11-picking-cancelled-top.jpg`, `I-11-delivery-ready-top.jpg`, `I-11-delivery-done-top.jpg`, `I-11-picking-tab-info-complementaire.jpg`, `I-11-picking-tab-note.jpg`, `I-11-picking-chatter.jpg`, `I-11-picking-gear-menu.jpg`

Breadcrumb `Réceptions / <ref>` (parent 13/500 teal, current 14/400) + gear; centre: one smart button **☰ Opérations
détaillées** (179×33, 1px `#d8dadd`, r 4, icon purple); right: bookmark icon + pager. Statusbar (h 32) like A-03:
buttons left (primary `#714b67`, secondary `#e7e9ed`), arrow steps right (current = teal outline `#017e84` on
`#e6f2f3`, last step r 0 4px 4px 0).

| State (record seen) | Buttons (primary = *) | Steps shown |
|---|---|---|
| Brouillon (delivery, no lines) | *Marquer comme à faire · Valider · Imprimer les étiquettes · Annuler | **Brouillon** › En attente › Prêt › Fait |
| Prêt (receipt) | *Valider · Imprimer · Imprimer les étiquettes · Annuler | Brouillon › **Prêt** › Fait |
| Prêt (delivery) | same | Brouillon › En attente › **Prêt** › Fait |
| Fait | Imprimer les étiquettes · Imprimer · Retourner (none primary) | Brouillon › Prêt › **Fait** (delivery: + En attente) |
| Annulé | Imprimer les étiquettes | Brouillon › Prêt › Fait › **Annulé** |
| En attente | **not seen** (0 records in that state) | — |

Receipts skip the **En attente** step; deliveries show it.

Sheet (white, 1px `#d8dadd`, r 4, p 24): ☆ + reference h1 33.6/500/40.3 `#111827` (no subtitle line). Two field
columns (labels 14/500 `#111827`, values from x 207 / x 804):

| Left (receipt) | Left (delivery) | Right |
|---|---|---|
| Réception de (partner; teal link when done) | Adresse de livraison | Date planifiée ? (datetime; red `#d23f3a` when late) |
| Type d'opération ("<Entrepôt>: Réceptions") | Type d'opération | Date limite ? (500 red when late; hidden when done) |
| Emplacement de destination | Emplacement d'origine | Date effective ? (only when Fait) |
| | | Disponibilité des produits ? (delivery Prêt: **"Disponible"** green `#008818`) |
| | | Document d'origine ? (placeholder "par ex. PO0032" on a new form) |

Notebook tabs **Opérations · Info complémentaire · Note** (active tab: top border `#714b67`, sides `#d8dadd`, bottom
white; p 8px 16px; inactive 1px `#d8dadd`).
- **Opérations**: editable list — **Produit** · **Conditionnement** · **Demande** · **Quantité** (not on draft) ·
  **Unité** · 📈 (`fa-area-chart` teal, tooltip "Rapport de prévision"; receipts only) · ☰ (`fa-list` teal, detailed
  operations) · 🗑 · optional toggle; header 14/500, cells p 8px 4.8px 8px 24px (first col). Link **Ajouter une
  ligne** (teal). Done / cancelled lines read-only, text at 76 % opacity, no 🗑 when done. A long list gets its own
  pager inside the tab ("1-40 / N" + ‹ ›, right-aligned above the header).
- **Info complémentaire**: `INFORMATIONS D'EXPÉDITION` Transporteur · Référence de suivi · Poids ? ("0,00 kg") ·
  Poids pour l'expédition ? | `AUTRES INFORMATIONS` Responsable.
- **Note**: full-width html field, placeholder **"Ajouter une note interne qui figurera sur le Bon de Préparation"**.
- Record gear (⚙ "Actions"): Imprimer ▸ · Dupliquer · Supprimer · Ajouter des propriétés — Annuler la réservation ·
  Verrouiller/Déverrouiller · Rebut · Alerte qualité. Nothing clicked.
- Chatter below (= G-22): Envoyer un message · Note · WhatsApp · Activités | 🔍 📎 👤N Suivre; creation lines by
  OdooBot "Ce(tte) transfert a été créé à partir de : <PO link>" and "Transfert créé".

## I-12 Detailed operations — `I-12-move-details-dialog.jpg` (+ metrics), `I-12-operations-detaillees-list.jpg`

- Line ☰ icon → dialog **"Ouvrir : Mouvement de stock"** (980 wide, r 4, header 58 tall with 1px rule, title
  16.8/500): Produit (teal link) · Demande ? ("1,00 Unités"); list **Stocker dans** · **Quantité** · **Unité de
  mesure** · 🗑, "Ajouter une ligne", total row under Quantité (14/500). Footer: **Enregistrer** (primary) · **Ignorer**.
  Closed with Ignorer; checked after: form not dirty, state, chatter count and `write_date` unchanged.
- Smart button **Opérations détaillées** → full page `stock.move.line` list (breadcrumb `Réceptions / <ref>` then
  **Opérations détaillées** + gear; Nouveau; no view switcher): Produit · Vers · Quantité · Unité de mesure
  (editable rows — nothing clicked).

## I-13 Prévision de Stock — `I-13-prevision-stock-top.jpg`, `I-13-prevision-stock-table.jpg`

From the line 📈 icon (client action). Control panel: **Réapprovisionner** (primary, 53 tall) · **Mettre la
quantité à jour** (secondary, wraps on 2 lines) · breadcrumb `… / <ref> / Prévision de Stock` · grey chip
**🏠 Entrepôt : <name>** (warehouse switcher). Header row: product name (teal ~18px/500) + "Valeur disponible : x DH";
right: big numbers **Disponible + Entrant − Sortant = Prévu** (value ~18px/500, label 14 below). Graph area
(Mesures etc.) shown **greyed with sample data** and helper "Essayez d'ajouter des transferts entrants ou sortants".
Table: **Réassort · Ticket · Unités · Utilisé par · Livraison** with rows (current one highlighted light teal),
then grey rows **Inventaire planifié** and **Prévue en attente**. Buttons not clicked.

## I-14 New delivery form — `I-14-new-delivery-form.jpg`

Seen by accident (a hash URL typed from a form opened a new record). Title empty, ☁ / ↺ beside the breadcrumb,
statusbar Brouillon, buttons as draft; Adresse de livraison input focused; Date planifiée = now. **Discarded with ↺**;
`stock.picking` count re-checked: 5 549, none created today.

## I-15 / I-16 / I-17 Livraisons, Interne, Fabrications — `I-15-livraisons-list.jpg`, `I-16-interne-empty.jpg`, `I-17-fabrications-list.jpg`

- Livraisons (1000): see I-10.
- **Interne (1001) — empty state**: title **Transferts internes**, facet Interne, views List · Kanban · Calendar;
  sample rows (REF0001…, greyed) behind a centred helper: illustration (document with smile on a purple circle),
  **"Aucun transfert interne trouvé. Créons-en un !"** 20.1/700 `#111827`, then 16.1/400 "Les transferts internes
  vous permettent de déplacer des produits d'un emplacement à un autre."
- **Fabrications (1005)**: model `mrp.production` (Fabrication app's list, opened from here). Views List · Kanban ·
  Calendar · Activity; columns ☐ · ☆ · Référence 114 · Lancer 88 (date, red when late) · Produit 338 · Activité
  suivante 121 · Source 118 · Statut des composants 164 · Quantité 97 · UdM 56 · Statut 72; footer sum under
  Quantité. All 7 orders here are Annulé. MO form belongs to the Fabrication catalogue.

## I-20 Ajustements de stock — `I-20-ajustements-list.jpg` (+ metrics), `I-20-ajustements-search.jpg`

Action 509 → `stock.quant` in **inventory mode** (title "Ajustements d'inventaire", truncated). **Editable list —
nothing in the rows was clicked.** Control panel: **Nouveau** (2-line tall) · **Appliquer à tout** (secondary bg
`#d8dadd`, 2 lines) · title + gear · search (no facet) · pager; no view switcher.
- Columns: ☐ · **Emplacement** 146 (sorted ▲) · **Produit** 146 · **Quantité disponible** 146 · **UdM** 49 ·
  **Quantité comptée** 138 · **Différence** 93 · **Date planifiée** 110 · **Utilisateur** 87 · buttons 292 · opt.
- Colours: negative on-hand → `#9a6b01` (warning); Différence negative → red `#d23f3a` 500, positive → green
  `#008818` 500.
- Row buttons (link style 14/500, p 0 5px): **⟲ Historique** (grey `#5f636f`) · then either **⊙ Copier** (teal) or
  **💾 Appliquer** (teal) + **✕ Effacer** (grey) when a counted quantity is set.
- Filtres: Emplacements internes · Emplacements de transit — Disponible · À compter · À appliquer · Produits favoris
  — En stock · Conflits · Stock négatif · Réservations — Date d'entrée ▸ — Mes comptages — custom. Regrouper par:
  Produit · Lieu · Catégories d'emplacement — custom (Assigné à, Catégories d'emplacement, Colis, Créé le/par, Date
  comptable, Date d'entrée, Date planifiée, Détenteur, Emplacement, Lot/numéro de série, Mis à jour le/par,
  Produit, Quantité comptée enregistrée, Société).
- Optional columns: ☐ Fréquence de l'inventaire (Jours) · ☐ Favori · ☐ Catégorie de produits · ☐ Date du dernier
  comptage · ☐ Quantité disponible · ☑ Quantité disponible · ☐ Date comptable · ☑ Date planifiée · ☑ Utilisateur.

## I-21 Rebut — `I-21-rebut-empty.jpg`, `I-21-new-scrap-form.jpg`

Action 508 (`stock.scrap`), title **Ordres de mise au rebut**; views **List · Kanban · Tableau croisé dynamique ·
Graphique**; 0 records → sample rows + helper **"Mettre au rebut"** / "La mise au rebut d'un produit retirera ce
dernier de votre stock. Le produit sera placé dans un emplacement de rebut qui peut être utilisé pour produire des
rapports." Columns: Référence · Date · Produit · Quantité · Unité de mesure · Emplacement d'origine · Emplacement de
rebut · Statut.
New form (looked, discarded with ↺, count re-checked 0): title **Nouveau**; statusbar *Valider | Brouillon › Fait;
fields Produit (focused) · Quantité (1,00) | Emplacement d'origine · Emplacement de rebut ("Virtual
Locations/Scrap") · Document d'origine · Réapprovisionner les quantités (checkbox). Chatter: Envoyer un message ·
Note (no WhatsApp/Activités) and a "Création d'un nouvel enregistrement…" line.

## I-22 Réassort — `I-22-reassort-list.jpg` (+ metrics)

Action 544 → 542 (`stock.warehouse.orderpoint`), default facets **À réàpprovisionner** + **Non reporté** (Odoo's
spelling). Layout: **left search panel** 220 wide (white, right border) with sections `EMPLACEMENTS` (Tous ·
▸ Physical Locations N) and `DÉCLENCHEUR` (Tous · Manuel N): header with folder icon, active item bg `#e6f2f3`
500, counters 13/500 at 76 %. List wider than the screen (horizontal scrollbar): ☐ · Produit · Emplacement · En
stock · Prévision · 📈 · Route · ⓘ · Quantité min · Quantité max · À commander · UdM · buttons · opt. Row buttons:
📈 Rapport de prévision · ⓘ Information de réassort · **🚚 Commander une fois** (teal link 14/500) · Automatiser ·
🔕 Reporter — none clicked. Filtres: Déclencheur manuel — À réàpprovisionner — Non reporté — custom. Regrouper par:
Entrepôt · Lieu · Produit · Catégorie — custom. No view switcher.
**Observation (for Ali, not an incident):** opening this menu makes Odoo compute its replenishment suggestions and
store them as a *manual* orderpoint record (1 created at the moment the page opened; count before: 0). This is
Odoo's own behaviour every time anyone opens Réassort; it orders nothing and changes no stock. Left alone (no undo).

## I-30 / I-31 / I-32 Produits — `I-30-produits-kanban.jpg`, `I-31-product-form-storable.jpg` (+ metrics), `I-31-product-tab-inventaire.jpg`, `I-31-product-plus-menu.jpg`, `I-32-variantes-list.jpg`

- Produits (535, `product.template`): facet **Produits**, views Kanban · List; card 400×81: image 64×64, name
  15.4/500, "Prix : x DH", ☆.
- Product form (storable product): buttons **Mettre la quantité à jour · Réapprovisionner · Imprimer les étiquettes**
  (all secondary — none clicked). Smart buttons (joined row, h 33): 🗎 Documents N · 📦 **Disponible** "N Unités" ·
  📈 **Prévisions** "N Unités" · ⇄ **Entrée : N / Sortie : N** · **Plus ▾** (bg `#e7e9ed`, r 0 4 4 0). Stat label
  12/400, value 12/500 `#714b67`, icon 21px `#714b67`. Plus ▸ Règles de réapprovisionnement N · Nomenclature N ·
  Stratégies de rangement · Points qualité N · Vendu "N Unités".
  Tabs Informations générales · Attributs & Variantes · Vente · **Inventaire** · Comptabilité (rest = Ventes V-11).
- **Inventaire tab**: `OPÉRATIONS` Routes ? (checkboxes **Acheter**, **Fabriquer**) + teal "→ Voir le diagramme" |
  `LOGISTIQUE` Responsable ? (avatar) · Poids ("kg") · Volume ("m³") · Délai de livraison au client ? ("jours") ·
  Code SH ? · Origine des marchandises ? ; then `CONDITIONNEMENT`, `DESCRIPTION POUR LES RÉCEPTIONS` (placeholder
  "Cette note est ajoutée aux bons de réception (par ex. où stocker les produits dans l'entrepôt).") ·
  `DESCRIPTION POUR LES BONS DE LIVRAISON` ("Cette note est ajoutée aux bons de livraison.") · `DESCRIPTION POUR LES
  TRANSFERTS INTERNES` ("Cette note est ajoutée aux transferts internes (par ex. où prendre les produits dans
  l'entrepôt)."). Section titles 13/700 caps with a 1px `#e6e6e6` underline (box-shadow).
- Variantes (536, `product.product`): no facet; views List · Kanban; columns = Achats A-11.

## I-40 Analyse › Stock — `I-40-analyse-stock.jpg` (+ metrics)

Action 534 (`product.product`, stock report): title **Stock**, Nouveau, no view switcher, pager. Left search panel
(filter type, checkboxes): `ENTREPÔTS` (Tous les entrepôts · one line per warehouse) · `CATÉGORIE` (☐ per
category). List (horizontal scroll): ☐ · Produit · Coût unitaire · Valeur totale · Disponible · ✎ (teal pencil =
"Ajustement de stock", not clicked) · Virtuellement disponible · Entrant · Sortant · Unité · row buttons **⟲
Historique · ⟳ Réassort · Emplacements · 📈 Prévisions**; footer totals (14/500 `#111827`). Search: Filtres
Disponible dans le PdV · Peut être vendu · Peut être acheté · Peut être inséré dans une note de frais — Favoris —
Avertissements — Archivé — **Produits disponibles · Quantité prévue négative** — custom; Regrouper par Type de
produit · Catégorie de produit · Catégorie de produit du PdV — custom.

## I-41 Analyse › Emplacements (stock quant list) — `I-41-emplacements-quants-list.jpg`, `I-41-search-dropdown.jpg`, `I-41-pivot.jpg`, `I-41-graph.jpg`

Action 510 → 511 (`stock.quant`, read mode): **Nouveau** · **Stock à date** (primary; opens a date wizard — not
clicked) · title **Emplacements** + gear; facet **Emplacements internes**; views **List · Tableau croisé dynamique ·
Graphique**. List: ☐ · Emplacement 128 · Produit 417 (teal link) · Quantité disponible 161 · ✎ · Quantité réservée
160 · Unité 58 · row buttons ⟲ Historique · ⟳ Réassort; footer totals. Search options = I-20. Pivot: rows =
Produit, columns = Emplacement, measure Quantité (Total column bold). Graph: bar, Quantité by Emplacement.

## I-42 Historique des déplacements — `I-42-historique-list.jpg`

Action 517 (`stock.move.line`), facet **Fait**, no Nouveau; views List · Kanban · Tableau croisé dynamique. Columns:
☐ · Date 146 (date-time) · Référence 84 · Produit 558 · De 71 · Vers 130 · Quantité 92 (**red `#d23f3a` for
outgoing**; incoming not on page 1) · Unité 55 · Statut 59 (badge) · opt; horizontal scrollbar. Filtres: À faire ·
Fait — Réception · Sortants · Interne · Fabrication — Date ▸ · Les 30 derniers jours · Derniers 3 mois · Derniers 12
mois — Inventaire — custom. Regrouper par: Produit · Statut · Date ▸ · Transferts · Lieu · Catégorie · Transporteur
— custom.

## I-43 Vieillissement de l'inventaire — `I-43-vieillissement-pivot.jpg`

Action 1191 (`stock.valuation.layer`), facets **Entrant** + **A une qté restante**; views **Tableau croisé
dynamique (default) · List · Graphique**. Pivot: rows = product category, columns = month of entry, measures **Qté
restante · Valeur restante**; Total row/col bold on `#f9fafb`. Mesures: Correction de la valeur de la facture avec
la devise de la facture · Qté restante ✓ · Quantité · Valeur restante ✓ · Valeur totale · Nombre.

## I-44 Performance (Analyse d'entrepôt) — `I-44-performance-graph-empty.jpg`, `I-44-performance-pivot-empty.jpg`

Action 554 (`stock.report`), title **Analyse d'entrepôt**, facets **Livraisons terminées** + **Date de transfert:
<mois année>**; views **Graphique · Tableau croisé dynamique**. Empty this month → greyed sample chart + helper
**"Pas encore de données !"**. Filtres: Transferts terminés · Livraisons terminées · Réceptions terminées — Date de
transfert ▸ — custom; no predefined group-bys (custom only); Comparaison: Date de transfert: Période précédente ·
Année précédente.

## I-50 Paramètres — `I-50-parametres-top.jpg`, `I-50-parametres-expedition.jpg`, `I-50-parametres-bottom.jpg`

Settings anatomy = G-24 (Enregistrer / Ignorer; left app list, **Inventaire** selected). Nothing ticked or saved.
- **Opérations**: Colis ? (off) · Transferts par lot ? (off) · Avertissements (off) · Politique de transfert (select
  "Livrer les produits dès qu'ils sont disponibles, avec des reliquats") · Qualité ? (on; sub-option Feuille de
  travail qualité off) · Jour et mois d'inventaire annuel ("31" + month select "Décembre") · Rapport de réception (off).
- **Code-barres**: Lecteur de codes-barres (on).
- **Expédition**: Email de confirmation (off) · Confirmation par SMS (on; teal links "→ Acheter des crédits",
  "→ Voir mes services") · Signature (off) · Modes de livraison (on).
- **Connecteurs d'expédition** (all off): UPS · DHL Express · FedEx · USPS · Bpost · Easypost · SendCloud · Shiprocket
  (each "Calculer les frais d'expédition et expédier avec …").
- **Produits**: Variantes (on) · Unités de mesure (on) · Conditionnements de produits (on).
- **Traçabilité**: Lots & Numéros de série (off) · Consignation (off).
- **Valorisation**: Coûts logistiques (off).
- **Entrepôt**: Emplacements de stockage (on) · Routes en plusieurs étapes (off) · Catégories d'emplacement (off).
- **Planification avancée**: Délai de sécurité pour les ventes (off) · Délai de sécurité pour les achats (off) ·
  Jours pour acheter ("0,00 jours").
- **Logistique**: Dropshipping (off).

## I-51…I-57 Configuration lists and forms

All lists: Nouveau · title + gear · search · pager; **no view switcher** unless stated; ⠿ drag handle column where
the model has a sequence. Record forms looked at only (no typing); none has a chatter or statusbar.
- **I-51 Entrepôts** (515, `stock.warehouse`): ☐ · ⠿ · Entrepôt 422 · Emplacement de stock 475 · Adresse 276.
  Form: smart button **⟳ Routes**; subtitle "Entrepôt" + name h1 33.6/500; Nom court ? · Adresse; one tab
  **Configuration de l'entrepôt**: `RÉAPPROVISIONNER` Acheter pour réapprovisionner ? ☑ · Fabriquer pour
  réapprovisionner ? ☑ · Réapprovisionner depuis ? (one checkbox per other warehouse).
- **I-52 Emplacements** (539, `stock.location`): facet **Interne**; ☐ · Lieu 412 · Type d'emplacement 795.
  **Internal locations are shown in red** (`text-danger` row decoration, `#d23f3a`). Form: smart buttons
  **Stratégies de rangement · Stock actuel**; "Nom de l'emplacement" + name h1; Emplacement parent ? (big value
  under the label); `INFORMATIONS COMPLÉMENTAIRES` Type d'emplacement ? · Est un emplacement de rebut ? · Est un
  emplacement de retour ? · Code-barres · Emplacement de réassort ? | `COMPTE CYCLIQUE` Fréquence de l'inventaire
  (Jours) ? · Dernier inventaire effectif ? · Prochain inventaire prévu ?; then full-width "Note externe…" placeholder.
- **I-53 Types d'opérations** (530, `stock.picking.type`): ☐ · ⠿ · Type d'opération 566 · Entrepôt 607 (11 rows).
  Form: "Type d'opération" + name h1 + teal **FR** (translate); tabs **Général · Matériel · App Code-barres**.
  Général: Type d'opération (selection, e.g. "Reçu") · Préfixe de la Séquence · Entrepôt · Code-barres | Type de
  retour · Emplacement de retour par défaut ? · Créer un reliquat ? ("Me demander"); `EMPLACEMENTS` Emplacement
  d'origine par défaut ? · Emplacement de destination par défaut ?. Matériel: `IMPRIMER SUR VALIDATION` Bon de
  livraison ? · Bon de retour ? · Étiquettes de produits ? (checkboxes) · `BALANCES` Connecter la balance ?; right:
  two help paragraphs (IoT) with teal "→ Documentation" / "→ Comment connecter des balances ?" links (these render
  in a serif fallback font). App Code-barres: `SCAN OBLIGATOIRE` Produit ? · Emplacement de destination ? ·
  `VALIDATION FINALE` Autoriser la validation complète du transfert ? · Forcer une destination sur tous les produits.
- **I-54 Stratégies de rangement** (504): empty → sample rows + "Aucune stratégie de rangement trouvée. Créons-en
  une !" / "Créez de nouvelles stratégies de rangement pour dispatcher automatiquement certains produits vers leur
  emplacement approprié au moment de la réception." Columns: ⠿ · Quand le produit arrive dans · Produit · Catégorie de
  produit · Ranger dans la sous-location de · Société.
- **I-55 Conditionnements de produits** (159): ☐ · ⠿ · Produit 302 · Conditionnement 195 · Quantité contenue 205 ·
  Unité de mesure 167 · Achats ☑ 102 · Ventes ☑ 102 · Société 99 (boolean cells are live toggles — not clicked).
- **I-56 Règles de réassort** (543): facet **Déclencheur: Automatique**; views List · Kanban; empty → sample rows
  (same columns and row buttons as I-22) + "Aucune règle de réassort trouvée" / "Définissez un règle de stock
  minimum afin qu'Odoo crée automatiquement des achats ou des ordres de fabrications pour réapprovisionner votre
  stock." Horizontal scrollbar.
- **I-57 Modes d'expédition** (1108, `delivery.carrier`): ☐ · ⠿ · Mode de livraison 689 · Fournisseur 484. (Same
  action as Ventes › Configuration; opened by URL it showed the Ventes navbar.)

## Wholesale pass — lots, returns, barcode (TRIAL `mosaid-test-2`, Odoo **20.0+e**, 2026-11-18)

Trial only (Ali's OK of 2026-11-18). Setting ticked: Inventaire › **Lots & Numéros de série**. Light theme on the trial
user. Viewport 1280×575. Screens in `replica/screens/inventaire/`.

ZZ-TEST records created in the trial (all on records the agent created):

| Type | Name | id |
|---|---|---|
| product.template | ZZ-TEST Carreau 60x60 (Biens, Suivi = Par lots, prix 100) | 1 |
| product.pricelist | ZZ-TEST Grossistes (2 rules: ≥10 → 10 % remise; ≥50 → prix fixe 80) | 2 |
| res.partner | ZZ-TEST Client Grossiste (no e-mail/phone; liste de prix ZZ-TEST Grossistes; limite 1 000) | 10 |
| sale.order | S00001 (20 u., confirmed) | 1 |
| stock.picking | WH/IN/00001 receipt 50 u. lot ZZ-TEST-LOT-001 (done) | 2 |
| stock.picking | WH/OUT/00001 delivery 20 u. (done) | 1 |
| stock.picking | WH/IN/00002 return of WH/OUT/00001, 5 u. (done) | 3 |
| stock.picking | WH/IN/00003 receipt 10 u. (Prêt, left open for the barcode screen) | 4 |
| stock.lot | ZZ-TEST-LOT-001 (35 in stock) | 1 |

| ID | Screen / state | Status | Screens |
|---|---|---|---|
| I-70 | Product form (20.0): Informations générales › **Suivi** (?) select: Aucun · Par quantité · **Par lots** · Par numéro de série unique; tabs Informations générales · Ventes · **Prix** · Achats · Inventaire · Comptabilité. Tab Prix = price-list rules of this product (Liste de prix · Quantité minimale · Prix unitaire · "Ajouter un prix") | documented | I-70-produit-new-suivi-par-lots |
| I-71 | Receipt Prêt: line columns Produit · Demande · Quantité + link **Détails**; smart buttons Allocation · Mouvements · **Code-barres** | documented | I-71-reception-pret-lien-details |
| I-72 | Dialog **Opérations détaillées**: Produit (link) · Demande; buttons right **Générer des lots** · **Importer des lots** (229×32, white, b #ced4da, not clicked); table Lot/numéro de série · Quantité · 🗑; "Ajouter une ligne"; footer total; Enregistrer · Ignorer | documented | I-72-…-vide, I-73-…-lot-saisi |
| I-74 | Line optional columns: Description ☑ · Date planifiée · Date limite · Transféré · **Numéros de série** (ticked → lot tags column) | documented | I-74-… |
| I-75 | Receipt Terminé (🔒 green #008818 after "Terminé"): lot shown as grey tag (12/500 #3d3d3d bg #d7d7d7 b #8f8f8f r 800px); buttons Imprimer · **Retour** · Déverrouiller; new smart button **Traçabilité** (↑ icon) | documented | I-75-… |
| I-76 | **Rapport de traçabilité** (from receipt): control panel only "Imprimer" + breadcrumb; H1 33.6/500; table Référence · Produit · Date · Lot/Série # · De · Vers · Quantité ("50,00 Unité(s)"); links #017e84 | documented | I-76-… |
| I-77 | Delivery Prêt from the order: lot reserved automatically, green badge "Disponible" on the line, "Disponibilité des produits: Disponible" (green); statusbar Brouillon · En attente · Prêt · Terminé; **Retour** button already present before validation | documented | I-77-… |
| I-78 | **Retour (20.0): no dialog.** Clicking Retour on the done delivery immediately creates a **draft receipt** WH/IN/0000x, "Recevoir de" = customer, "Document d'origine: Retour de WH/OUT/…", one line per product with **Demande 0,00**; chatter "Ce(tte) transfert a été créé à partir de : WH/OUT/…" | documented | I-78-retour-brouillon-cree-sans-dialogue |
| I-79 | Return draft bottom: buttons **Effacer** · **Tout renvoyer** (fill all / clear quantities). After demand 5 + Marquer comme à faire, the lot is filled from the delivery automatically | documented | I-79-… |
| I-80 | Produits › Lots / Numéros de série — list: Lot/numéro de série (bold) · Produit · Activités · Quantité en stock | documented | I-80-lots-list |
| I-81 | Lot form: label "Lot/numéro de série (?)" over big name input 33.6/400; INFORMATIONS: Produit · Référence · **Clients** (tags); INVENTAIRE: Quantité en stock (link); DESCRIPTION; smart buttons Ventes · Transferts · Traçabilité | documented | I-81-lot-form |
| I-82 | Lot traceability: 3 rows (return in, delivery out, receipt in), De/Vers with partner links; th p 12px b B#212529, td p 12px b B#dee2e6, row 46 high | documented | I-82-… |
| I-83 | Barcode screen on a done transfer: header 66 (‹ back, ref, ⚙), dark band bg #343a40 16px #fff "⚠ Ce transfert est déjà effectué"; footer button full width "Retourner les produits" | documented | I-83-… |
| I-84 | **Barcode scan screen** (ready receipt): dark band "🏷 Scanner un produit [barcode icon]" (0,66 1280×80); line card 155 high: product name, barcode icon, qty "0/10" 33.6/400 mono-like, buttons + · ✎ (42×42 r 6px) and "+10"; lines area bg #e7ebed; footer 59 high, two buttons 628×42 **Ajouter un produit** · **Valider** (nothing clicked) | documented | I-84-code-barres-reception-a-scanner |
| I-85 | Barcode ⚙ menu: section "🖨 Imprimer" (Imprimer les opérations de transfert · Imprimer le bon de livraison · Imprimer les étiquettes), section "Opérations" (See Allocation · red gradient **🗑 Annuler le transfert**) — none clicked | documented | I-85-… |

Not done / skipped:
- **Product packaging (Conditionnement carton/pack) form**: in 20.0 it sits behind the setting "Unités de mesure et
  conditionnement" (`group_uom`), which was **not** on the approved tick list → not ticked, not captured. (17.0 list
  already in the catalogue as I-55.)
- Emplacements de stockage / multi-entrepôts: not needed, not ticked. Générer / Importer des lots dialogs: not opened.
- Trial browser tab froze several times (renderer timeouts ~30–45 s) after clicks; each recovered after waiting.

## Units of measure & packaging pass (TRIAL `mosaid-test-2`, Odoo **20.0+e**, 2026-11-18)

Ali's OK of 2026-11-18. Setting ticked: Inventaire › Paramètres › Produits › **Unités de mesure et conditionnement**
(`sell_purchase_uom`; nothing else changed). Viewport 1280×575 (info bar). Screens in `replica/screens/inventaire/`.

**Key 20.0 model change**: there is **no separate "Conditionnement" (product.packaging) model and no UoM categories**.
A packaging *is* a unit of measure ("Pack de 6" = 6 × Unité(s)); the product lists which of those units it may be sold
in (field **Conditionnements**, `uom_ids`), and packaging barcodes live in a small list model "Codes-barres
d'emballage" (Produit · Code-barres · Unité). The 17.0 list I-55 (Conditionnements de produits) has no 20.0 equivalent.

ZZ-TEST records added (on top of the lots-pass table above):

| Type | Name | id |
|---|---|---|
| uom.uom | ZZ-TEST Carton de 10 (10 × Unité(s)) | 31 |
| product.template | ZZ-TEST Carreau 60x60: Conditionnements = ZZ-TEST Carton de 10 | 1 |
| Codes-barres d'emballage | ZZ-TEST Carreau 60x60 · ZZTEST0010 · ZZ-TEST Carton de 10 | — |
| sale.order | S00002 draft quote, ZZ-TEST Client Grossiste, 3 × ZZ-TEST Carton de 10 | 2 |
| purchase.order | P00001 confirmed, vendor = ZZ-TEST Client Grossiste (reused), 2 × ZZ-TEST Carton de 10, price 0 | 1 |
| stock.picking | WH/IN/00004 receipt from P00001, 20 Unité(s), **Prêt — left open, not validated** | 5 |

| ID | Screen / state | Status | Screens |
|---|---|---|---|
| I-86 | Setting box **off**: section band "Produits" (218,263 1030×40, 15/500/18 #000, bg #e7ebed, p 11.2px 16px 11.2px 32px). Box 472×79 p 0 16px; checkbox 14×14 b #adb5bd r 3.5px bg #fff; right pane p-left 12px b L#dee2e6; label 14/500 #212529 + teal "?" (doc link); help 14/400 #495057/0.76: "Vendre et acheter des produits dans différentes unités de mesure ou conditionnements" | documented | I-86-parametre-unites-conditionnement-off |
| I-87 | Setting **on** (after Enregistrer, page reloads): checkbox bg+border #017e84; new link button "→ Unités et conditionnements" (195×22, 14/500 #017e84, oi arrow icon 14px, r 6px) under the help | documented | I-87-parametre-unites-conditionnement-on-lien |
| I-88 | **Unités et conditionnements** list (`uom.uom`, action 224; also reachable from Achats): columns ☐ 40 · ⠿ 29 · Nom de l'unité 487 · Contient 102 (right-aligned, 3 decimals "6,000") · Unité de référence 574 · ⚙ 32. Base units have empty Contient/Référence. Default rows: Minutes 0,017 Heures · Unité(s) · Heures · mm · m² · ml · g · KWH · Pack de 6 6,000 Unité(s) · Jours 8,000 Heures · m 100,000 cm · L 1 000,000 ml · kg 1 000,000 g · t 1 000,000 kg. Row 39 high b B#dee2e6; th 14/400 #495057 p 8px 4.8px. **No category column / no categories menu** | documented | I-88-unites-conditionnements-list |
| I-89 | Unit form (Pack de 6): one card (16,108 1248×123, bg #fff b #dee2e6 r 8px p 24px), two rows only: **Nom de l'unité** (label 14/500) · input 473 wide; **Quantité ?** · number "6,00000" (80 wide) + Unité de référence many2one (150). Control panel centre: smart button **Codes-barres des emballages** (barcode icon, 203×33, 14/500, bg #fff b #ced4da r 6px). No chatter | documented | I-89-unite-form-pack-de-6 |
| I-90 | "Codes-barres d'emballage" list from that button: Produit 403 · Code-barres 403 · Unité 403 (inline editable, empty) | documented | I-90-codes-barres-emballage-list-vide |
| I-91 / I-92 | New unit form: name input focused (teal underline), Quantité 1,00000, placeholder "Unité de référence"; reference dropdown offers Unité(s) · Créer "…" · Créer et modifier… · Recherche avancée…. Saved as **ZZ-TEST Carton de 10 = 10,00000 Unité(s)** | documented | I-91-unite-form-nouveau, I-92-unite-form-zz-test-carton-de-10 |
| I-93 | Product form, Informations générales: unit now shown after prices: "Prix de vente 100,00 DH **par Unité(s)**", "Coût 0,00 DH par Unité(s)" (uom many2one 207×24 at x 1017); "Quantité disponible 35,00 Unité(s)" | documented | I-93-produit-general-prix-par-unite |
| I-94 | Product › tab **Ventes** › `VENTES INCITATIVES & CROISÉES` (separator 13/700 #495057): **Conditionnements ?** (many2many tags, `uom_ids`, 419×24 at 197,359) + link "→ Codes-barres" (14/500 #017e84) under it · Produits optionnels ?; right `BRÈVE DESCRIPTION`. (Inventaire tab has no packaging field.) | documented | I-94-produit-ventes-conditionnements-vide |
| I-95 | Conditionnements dropdown: every unit, each with its ratio in grey on the right ("ZZ-TEST Carton de 10   10 Unité(s)", "Pack de 6 6 Unité(s)", "Minutes 0.02 Unité(s)", "L 1000 Unité(s)"… — ratios shown against the product unit even across kinds); menu bg #f8f9fa b #dee2e6 r 12px p 4px, item p 3px 20px r 8px, hover bg #000/0.08 | documented | I-95-produit-conditionnements-dropdown |
| I-96 | Tag "ZZ-TEST Carton de 10 ×" (154×23, 12/500 #3d3d3d, bg #d7d7d7, b #8f8f8f, r 800px, p 3px 9.8px) | documented | I-96-produit-conditionnements-tag-carton |
| I-97 / I-98 | "→ Codes-barres" opens Codes-barres d'emballage filtered on the product; Nouveau adds an inline row (Produit pre-filled, Code-barres text, Unité many2one listing only matching units with ratio). Saved row: ZZ-TEST Carreau 60x60 · ZZTEST0010 · **ZZ-TEST Carton de 10** (unit is a teal link #017e84) | documented | I-97-codes-barres-emballage-ligne-edition, I-98-codes-barres-emballage-ligne-enregistree |
| I-99 | **Quote line unit** (Ventes, S00002): column **Unité** between Quantité and Prix unitaire (td 69 wide → value truncated "ZZ-TEST C"); forecast icon after Quantité. With the product set, the unit dropdown lists **only the product's units**: "ZZ-TEST Carton de 10  10 Unité(s)" (grey ratio #495057/0.76) · "Unité(s)" · Recherche avancée… (menu 332×90). Caution: once, before the line had settled, the dropdown listed all units | documented | I-99-devis-ligne-unite-dropdown-conditionnements |
| I-100 | **Conversion on the quote**: unit Carton de 10, Quantité 3,00 → **Prix unitaire 1 000,00** (= 10 × 100) and the price-list rule "≥10 units → 10 %" applied (Rem.% 10,00, Montant 2 700,00 DH; totals 2 700 HT / 540 TVA / 3 240 TTC; "Avantage total 360,00 DH"). Qty stays in cartons on the quote; price is converted per carton | documented | I-100-devis-ligne-3-cartons-prix-converti |
| I-101 | Purchase RFQ line (Achats): columns Produit · Quantité · Unité · Prix unitaire · Taxes · Montant; unit dropdown again limited to the product's units; line "2,00 · ZZ-TEST Carton de 10". After confirm (P00001): columns Quantité · Reçu · Facturé · Unité | documented | I-101-achat-ligne-2-cartons |
| I-102 | **Receipt WH/IN/00004 (Prêt)**: by default the line is in the **product unit**: Demande 20,00 · Quantité 20,00 · Unité(s) (2 cartons × 10). Smart buttons Mouvements · Code-barres | documented | I-102-reception-pret-demande-en-unites |
| I-103 | Line optional columns now: Description ☑ · **Qté de conditionnements** · **Conditionnement** · Date planifiée · Date limite · Transféré · Numéros de série | documented | I-103-reception-colonnes-optionnelles-conditionnement |
| I-104 | With both ticked: ⠿ 29 · Produit 291 · **Qté de condi…** 103 (`packaging_uom_qty`, "2,00", right-aligned) · **Conditionnement** 278 (`packaging_uom_id`, "ZZ-TEST Carton de 10") · Demande 103 · Quantité 103 · Unité 138 · Détails 147 · 🗑 40; row 40 high b B#dee2e6 | documented | I-104-reception-qte-conditionnements-colonnes |

Not done: receipt not validated (left Prêt); delivery from S00002 not made (quote left draft); Achats › Configuration
menu not opened; no pallet unit created (one carton unit was enough to show the flow). Trial tab froze ~30 s after
saving settings and after saving the quote; recovered after waiting.

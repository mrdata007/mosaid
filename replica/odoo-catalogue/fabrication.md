# Fabrication (Manufacturing, `mrp`) — screen catalogue

Odoo 17.0 Enterprise (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics
in `replica/screens/fabrication/` (git-ignored). Shared chrome (navbar, control panel, search, pager, list / kanban /
calendar / pivot / graph / activity anatomy, form, chatter, dialogs, settings) is in `00-global.md`; this file lists
only what is specific to Fabrication. No company data here. ID prefix: **F-**. Main model `mrp.production` ("ordre
de fabrication", OF) unless stated.
Shorthand: `x,y WxH | size/weight/line-height | colour | bg | p | m | b | r`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b. "Nouveau" forms opened untouched and left with **↺** only; count checked
before / after with `search_count`. Never clicked: Confirmer, Deconstruction, Programmer, Annuler, Annuler la
réservation, Vérifier la disponibilité, Imprimer items, Imprimer les étiquettes, Réapprovisionner, Calculer, any
Actions item, any settings tick.

**Incidents: none.** Data check (search_count, incl. archived): mrp.production 7 → 7 · mrp.bom 0 → 0 · mrp.bom.line
0 → 0 · mrp.workcenter 0 → 0 · mrp.unbuild 0 → 0 · mrp.routing.workcenter 0 · mrp.workorder 0 · stock.scrap 0 → 0;
records created / written today in these models: 0. (One read_group on `state` at the start, read-only, to learn the
7 OFs are all *Annulé*.)

**The app is not fully empty:** 7 old manufacturing orders exist, **all cancelled** (2023). No BoM, no work centre, no
unbuild, no scrap. The default facet **À faire** hides them → the default landing screen IS the empty state.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| F-00 | Top menus (menu tree) | navbar | documented | F-00-menu-operations |
| F-01 | Ordres de fabrication: empty state (default facet), list with data, search, optional cols, selection bar / Imprimer / Actions, kanban, calendar, pivot, graph, activity, gear | Opérations › Ordres de fabrication | documented (+3 metrics) | F-01-* |
| F-02 | MO form, state **Annulé**: tabs Composants / Divers, gear, chatter | row | documented (+metrics) | F-02-* |
| F-03 | Aperçu de l'ordre de fabrication (MO overview report) + Afficher menu | form › stat button *Vue d'ensemble* | documented (+metrics) | F-03-* |
| F-04 | **New MO form** (Brouillon), both tabs — discarded ↺ | Nouveau | documented (+metrics) | F-04-* |
| F-10 | Ordres de déconstruction: empty list, search, kanban, activity (switcher only) | Opérations › Ordres de déconstruction | documented | F-10-* |
| F-11 | **New unbuild form** — discarded ↺ | Nouveau | documented (+metrics) | F-11-* |
| F-12 | Rebut (same action 508 as Inventaire I-21) | Opérations › Rebut | documented (= I-21) | F-12-rebut-empty |
| F-20 | Produits (product.template, facet **Produits**): kanban, list, search | Produits › Produits | documented | F-20-* |
| F-21 | Product form seen from Fabrication: smart buttons + Plus menu | row | documented (form body = I-31 / V product form) | F-21-* |
| F-22 | Variantes de produit list | Produits › Variantes de produit | documented (= A-11 / I-32) | F-22-variantes-list |
| F-30 | Nomenclatures: empty list, search, optional cols, kanban | Produits › Nomenclatures | documented | F-30-* |
| F-31 | **New BoM form**, both tabs — discarded ↺ | Nouveau | documented (+metrics) | F-31-* |
| F-40 | Analyse de la production (mrp.report): graph + pivot, empty | Analyse › Analyse de la production | documented | F-40-* |
| F-50 | Paramètres (Fabrication block, every setting) | Configuration › Paramètres | documented (+metrics) | F-50-* |
| F-51 | Postes de travail list + kanban (empty) — **menu hidden** (Ordres de travail off), opened by action URL | (hidden) action 675 | documented | F-51-* |
| F-52 | **New work centre form**, both tabs — discarded ↺ | Nouveau | documented (+metrics) | F-52-* |
| — | MO states Brouillon / Confirmé / En cours / À clôturer / Fait | — | **not seen**: 0 records in those states (only Annulé exists); new form shows Brouillon | — |
| — | BoM / work centre / unbuild existing-record forms, BoM overview report, MO "Composants" lines with data, work orders tab, Planning (MPS) | — | not opened: 0 records / feature off (Ordres de travail, Programme directeur de production, Sous-traitance, Sous-produits all off) | — |
| — | Imprimer items (Ordre de production, étiquettes ZPL/PDF, Analyse des coûts), Actions items (Exporter, Dupliquer, Supprimer, Fractionner, Fusionner, Marquer comme fait, Annuler la réservation), selection-bar buttons, Confirmer, Deconstruction, Calculer, Réapprovisionner, Imprimer les étiquettes, settings ticks, *Configurer les codes-barres* / *Imprimer les codes-barres* links | — | **not clicked** (writes, reports or unknown → trial) | — |
| — | Phone width | — | not captured (README screen limit) | — |

---

## F-00 Top menus — `F-00-menu-operations.jpg`

Navbar: app name **Fabrication** · **Opérations** · **Produits** · **Analyse** · **Configuration**. Anatomy = G-07.

| Menu | Items (exact order) |
|---|---|
| Opérations | Ordres de fabrication · Ordres de déconstruction · Rebut |
| Produits | Produits · Variantes de produit · Nomenclatures |
| Analyse | Analyse de la production |
| Configuration | Paramètres (only item — Postes de travail / Opérations / Types d'unbuild are hidden while *Ordres de travail* is off) |

No section headers (`#`) in any of these dropdowns. Default screen of the app = Ordres de fabrication (action 685).

## F-01 Ordres de fabrication — `F-01-mo-list-empty.jpg` (+metrics), `F-01-mo-list-all.jpg` (+metrics), `F-01-search-dropdown.jpg`, `F-01-optional-columns.jpg`, `F-01-selection-bar.jpg`, `F-01-selection-actions-menu.jpg`, `F-01-kanban.jpg` (+metrics), `F-01-calendar.jpg`, `F-01-pivot.jpg`, `F-01-graph.jpg`, `F-01-activity.jpg` (last four at 0.6 scale)

Action 685 (`mrp.production`), default facet **À faire** (filter). Control panel: **Nouveau** · title **Ordres de
fabrication** + gear · search · pager · views **List · Kanban · Calendar · Tableau croisé dynamique · Graphique ·
Activity** (6 buttons).
- **Empty state (default):** sample rows (fake data, faded) + illustration + title **"Aucun ordre de fabrication
  trouvé. Créons-en un."** (20.1/700 `#111827`) + text "Utilisez les ordres de fabrication (OF) pour construire des
  produits finis tout en consommant des composants : par ex. 1 table = 4 pieds de table + 1 dessus de table" (16.1/400
  `#374151`, box 620 wide centred). Anatomy = G-23.
- **List columns** (default visible): ☐ 41 · ☆ priorité 28 · **Référence** (14/500) · **Lancer** (date; overdue = red)
  · **Produit** · **Activité suivante** (clock icon teal `#017e84`) · **Source** · **Statut des composants** ·
  **Quantité** (right, footer sum 14/500 `#111827`) · **UdM** · **Statut** (badge) · optional toggle. Widths with data:
  114 · 88 · 338 · 121 · 118 · 164 · 97 · 56 · 72. Row h 40.
- **Statut badges** (pill 12/500/13.2, p 3px 9.84px, r 800, white): **Annulé** `#d44c59`; sample data also shows
  **Confirmé** `#17a2b8` (info), **Fait** green, **Brouillon** grey (light).
- **Optional columns** (☑ = default): ☑ Priorité · ☐ Distribution analytique · ☑ Lancer · ☐ Fin · ☐ Date limite ·
  ☑ Produit · ☐ Lot/numéro de série · ☐ Nomenclature · ☑ Activité suivante · ☑ Source · ☐ Responsable · ☑ Statut des
  composants · ☐ Statut de préparation de l'OF · ☑ Quantité · ☑ UdM · ☑ Statut · *Ajouter un champ personnalisé*.
- **Search dropdown** — Filtres (groups separated by rules): **À faire** (✓ default) · Favoris · Déconstruire · Fait ·
  Annulé | Brouillon · Confirmé · En cours · À clôturer | En attente de composants · OF prêt | Retards · Composants en
  retard | Date ▸ | Avertissements | Ajouter un filtre personnalisé. Regrouper par: **Produit · Statut · Disponibilité
  des composants · Groupe d'approvisionnement · Date ▸** | Ajouter un groupe personnalisé. Favoris: Enregistrer la
  recherche actuelle ▸.
- **Gear (view):** Importer des enregistrements · Tout exporter · Connaissances (insert in Knowledge) · Feuille de
  calcul (insert in spreadsheet).
- **Selection bar** (1 row ticked): "1 sélectionné(s) ×" (teal outline box) · **Programmer** · **Annuler la
  réservation** · **Vérifier la disponibilité** · **Annuler** (grey buttons, 2-line labels wrap) · **🖨 Imprimer ▾** ·
  **⚙ Actions ▾**; title shrinks to "Ordres de fa…". Imprimer ▾: Ordre de production · Étiquette de produit fini (ZPL)
  · Etiquette du produit fini (PDF) · Analyse des coûts. Actions ▾: Exporter · Dupliquer · Supprimer · Fractionner ·
  Fusionner · Marquer comme fait · Annuler la réservation. **Nothing clicked inside.**
- **Kanban:** 3 columns, card 405×63 (m 4px 8px, white, 1px `#d8dadd`): ☆ + product name 15.4/500 `#111827` | qty +
  UdM right 14/400; line 2 = reference + date + activity clock (muted); state badge bottom-right **square** (10.5/400,
  p 2.6px 8.6px, bg `#d44c59` for Annulé). Renderer bg `#f9fafb`, p 8.
- **Calendar:** default scale **Semaine**, buttons ← → · Semaine ▾ · Aujourd'hui · "novembre 2026 Semaine 47";
  mini-month on the right; no Nouveau button in this view. Anatomy = G-17.
- **Pivot:** Mesures ▾ · Insérer dans feuille de calcul · flip / expand / download icons; rows Total › months
  (by date), measure **Nombre**. Graph: bar chart, measure **Quantité de produits**, x-axis **Fin** (month).
- **Activity:** columns Email · Appeler · Réunion · À faire · Rappel · Télécharger un document · Demander une signature
  · Approuver; link "+ Planifier une activité" (not clicked). Anatomy = G-20.

## F-02 MO form, state Annulé — `F-02-mo-form-cancelled.jpg` (+metrics), `F-02-mo-form-tab-divers.jpg`, `F-02-mo-form-gear-menu.jpg`, `F-02-mo-form-chatter.jpg`

- **Control panel:** Nouveau (outline) · breadcrumb "Ordres de fabrication / <ref>" + gear · **centre: stat button
  "☰ Vue d'ensemble"** (147×33, white, 1px `#d8dadd`, r 4, 14/500, the button box sits in the control panel) · right:
  Knowledge search icon (bookmark) · pager `1 / 7` + ‹ ›.
- **Header:** left **Imprimer les étiquettes** (grey); right statusbar **Brouillon › Confirmé › Fait › Annulé**
  (current = Annulé: bg `#e6f2f3`, 1px teal `#017e84`, 14/500 `#111827`, last chevron r 0 4 4 0). For a cancelled OF
  the statusbar shows Annulé appended; on a new OF only Brouillon › Confirmé › Fait.
- **Sheet** (white, 1px `#d8dadd`, r 4, p 24): small label **Référence de l'OF** (14/400) above ☆ + **h1 reference**
  (33.6/500/40.3 `#111827`). Two groups: left **Produit** (m2o link teal) · **Quantité** "<n> / <UdM>" + right-aligned
  "**À fabriquer**" label + forecast-chart icon button (39×22 grey) · **Nomenclature**?; right **Date de début**? ·
  **Fin**? · **Responsable** · **Date de Livraison**. Labels 14/500 `#111827`; "?" = teal tooltip mark.
- **Tabs:** **Composants** (list: Produit · De · A consommer · Quantité · UdM · Cons… · optional toggle; empty here)
  · **Divers** (Type d'opération · Emplacement des composants? · Emplacements des produits finis? | Source? ·
  Distribution analytique). Active tab: white, borders T `#714b67` (as measured) · R/L `#d8dadd` · B white, p 8 16, h 38; inactive tab
  1px `#d8dadd` all round, text `#374151`.
- **Gear (record):** Imprimer ▸ · Dupliquer · Supprimer · Fractionner (not clicked).
- **Chatter** (below the sheet at this width): Envoyer un message · Note · WhatsApp · Activités | 🔍 · 📎 · followers
  0 · Suivre. Tracking lines show state changes "Confirmé → Annulé (Statut)", "Prêt → Aucun (Statut de préparation de
  l'OF)", plus "Ordre de fabrication créé" by OdooBot.

## F-03 Aperçu de l'ordre de fabrication — `F-03-mo-overview.jpg` (+metrics), `F-03-mo-overview-afficher.jpg`

Client action 1004 (opened from the *Vue d'ensemble* stat button; read-only report). Control panel: **Imprimer** +
**Déplier** (primary plum, h 32) · breadcrumb "Ordres de fabrication / <ref>" over subtitle "Aperçu de l'ordre de
fabrication" · centre **▼ Afficher ▾** (grey, funnel icon). Afficher menu (check toggles, client-side): ✓ Réassorts ·
✓ Disponibilités · ✓ Réceptions · Coûts unitaires · ✓ Coûts de l'ordre de fabrication · ✓ Coûts réels.
Table (full width, th 14/500 p 12, rows p 12, 1px `#d8dadd` bottom): columns *(product)* · Statut · Quantité · *(UdM)*
· Virtuellement disponible / Disponible · Réservé · Ticket · Coût de l'ordre de fabrication · Coût réel. Product =
teal link; state badge pill; Ticket shows "Prévu <date>" in warning brown + forecast-chart icon; footer row
**Coût unitaire** with both cost columns. Imprimer / Déplier not clicked.

## F-04 New MO form — `F-04-mo-new-form.jpg` (+metrics), `F-04-mo-new-tab-divers.jpg`

Opened with Nouveau, nothing typed, left with **↺** (count 7 → 7).
- Breadcrumb "Ordres de fabrication / **Nouveau**" + gear + **☁ ↺** (unsaved mark shows by default on a new OF). Stat
  button *Vue d'ensemble* still in the centre; no pager.
- Header: **Confirmer** (primary `#714b67`) · **Imprimer les étiquettes**; statusbar **Brouillon** (current, first
  chevron r 4 0 0 4) › Confirmé › Fait.
- Sheet: title label + ☆ + h1 **Nouveau**; **Produit** input autofocused (placeholder "Produit à construire...", teal
  1px bottom border) · **Quantité** 1,00 + À fabriquer chart button · Nomenclature?; right **Date planifiée**? (now) ·
  **Fin**? (now + 1 h) · **Responsable** (avatar 24×24 + current user) · Date de Livraison.
- Tab Composants: Produit · De · A consommer · UdM + **Ajouter une ligne** (teal link). Tab Divers = same fields as
  F-02 (Type d'opération pre-filled with the warehouse's Manufacturing type, both locations = stock).

## F-10 Ordres de déconstruction — `F-10-unbuild-list-empty.jpg`, `F-10-unbuild-search-dropdown.jpg`, `F-10-unbuild-kanban-empty.jpg`

Action 694 (`mrp.unbuild`), no default facet; views **List · Kanban · Activity**. Empty state: **"Aucun ordre de
déconstruction trouvé"** / "Un ordre de déconstruction est utilisé pour décomposer un produit fini en composants."
Columns: ☐ · Référence · Produit · Nomenclature · Ordre de fabrication · Quantité · Unité de mesure · Emplacement
d'origine · Statut (sample badges Brouillon / Fait). Search: Filtres **Brouillon · Fait** | Ajouter un filtre
personnalisé; Regrouper par **Produit · Ordre de fabrication** | custom group; Favoris.

## F-11 New unbuild form — `F-11-unbuild-new-form.jpg` (+metrics)

Opened untouched, left with ↺ (mrp.unbuild 0 → 0). Breadcrumb "Ordres de déconstruction / Nouveau" + ☁ ↺; no stat
button. Header **Deconstruction** (primary, label exactly so, no accent); statusbar **Brouillon › Fait**. Sheet (h 251):
h1 **Nouveau** (no small label above); left **Produit** (focused) · Nomenclature · Quantité 1,00; right Ordre de
fabrication · Emplacement d'origine? · Emplacement de destination? (both pre-filled stock). Chatter below with Envoyer
un message · Note · Activités (no WhatsApp) and a pending "Création d'un nouvel enregistrement..." line.

## F-12 Rebut — `F-12-rebut-empty.jpg` (0.6 scale)

Same action 508 as Inventaire **I-21** (title "Ordres de mise au rebut", empty state "Mettre au rebut"). Not redone.

## F-20 Produits — `F-20-produits-kanban.jpg`, `F-20-produits-search-dropdown.jpg`, `F-20-produits-list.jpg`

Action 691 (`product.template`), default facet **Produits** (filter); views **Kanban** (default) · **List**; pager
`1-80 / 10000+`. Kanban card = image placeholder left + name 15.4/500 + "[internal ref]" + "Prix : <n> DH"; ☆ top
right (same card as the Ventes product kanban). List columns: Nom du produit · Référence interne · Étiquettes de modèle
de produit (tag pills) · Prix de vente · Coût · En stock · Prévu · Unité (horizontal scrollbar at 1280).
Search — Filtres: Interventions · **Produits** (✓) | **Produits fabriqués · Composants de nomenclature** | Disponible
dans le PdV · Peut être vendu · Peut être acheté · Peut être inséré dans une note de frais | Favoris | Avertissements |
Archivé | Ajouter un filtre personnalisé. Regrouper par: Type de produit · Catégorie de produit · Catégorie de produit
du PdV | custom group.

## F-21 Product form from Fabrication — `F-21-product-form-top.jpg`, `F-21-product-form-plus-menu.jpg`

Same form as Ventes / Inventaire (I-31). Smart buttons in the control panel for a consumable: **Documents** · **Entrée /
Sortie** (two-line) · **Nomenclature 0** (flask icon — Fabrication adds it) · **Stratégies de rangement** · **Plus ▾**
(→ Points qualité 0 · Achetés <qty>). Header: Réapprovisionner · Imprimer les étiquettes (not clicked). Tabs:
Informations générales · Attributs & Variantes · Achat · Inventaire · Comptabilité. (A storable product would also show
"Utilisé dans" / "Fabriqué" buttons once BoMs exist — not observable here, 0 BoMs.)

## F-22 Variantes de produit — `F-22-variantes-list.jpg` (0.6 scale)

Action 692 (`product.product`), no facet, views Kanban · **List** (opens on list): Référence interne · Nom · Valeurs de
la variante · Prix de vente · Coût · En stock · Prévu · Unité. = Achats A-11 / Inventaire I-32.

## F-30 Nomenclatures — `F-30-bom-list-empty.jpg`, `F-30-bom-search-dropdown.jpg`, `F-30-bom-kanban-empty.jpg`

Action 679 (`mrp.bom`), no facet, views **List · Kanban**. Empty state: **"Aucune nomenclature disponible. Créons-en
une !"** / "Une nomenclature permet de définir une liste de matières premières nécessaires à la fabrication du produit
fini ; via un ordre de fabrication ou un kit de produits." List has a **drag handle** column (⠿, sequence) after the
checkbox; columns Produit · Référence · Type de nomenclature (sample "Fabriquer ce produit"). Optional: ☑ Référence ·
☐ Variante de produit · ☐ Quantité · ☐ Unité de mesure. Search — Filtres **Fabrication · Kit** | **Archivé** | custom;
Regrouper par **Produit · Type de nomenclature · Unité de mesure** | custom.

## F-31 New BoM form — `F-31-bom-new-form.jpg` (+metrics), `F-31-bom-new-tab-divers.jpg`

Opened untouched, left with ↺ (mrp.bom 0 → 0). Breadcrumb "Nomenclatures / **False**" (Odoo 17 shows the literal word
False for a new BoM) + ☁ ↺. Centre stat button **☰ Aperçu des nomenclatures**. **No header / statusbar, no h1**: the
sheet opens straight on the groups. Left **Produit** (focused) · Variante de produit? · Quantité? 1,00 + "Unités";
right **Référence** · **Type de nomenclature** radio ◉ Fabriquer ce produit / ○ Kit (checked radio teal `#017e84`).
Tab **Composants**: Composant · Quantité · Unité de mesure du produit + optional toggle + Ajouter une ligne (drag-handle
column). Tab **Divers**: Consommation flexible? radio ○ Autorisé / ◉ Autorisé avec avertissement / ○ Bloqué |
Distribution analytique · Délai de fabrication? "0 jours" · Jours pour préparer l'ordre de fabrication? "0 jours" +
teal link **Calculer** (not clicked). Chatter below: Envoyer un message · Note.

## F-40 Analyse de la production — `F-40-analyse-graph-empty.jpg`, `F-40-analyse-pivot-empty.jpg` (0.6)

Action 706 (`mrp.report`), default facet **Date de fin: 2026**; views **Graphique** (default, line chart sample by week
"W41 2026…", x-axis "Date de fin") · **Tableau croisé dynamique**; no Nouveau. Empty: faded sample + illustration +
**"Pas encore de données !"** (no sub-text). Search: Filtres Date de fin ▸ | custom; Regrouper par Produit · Date de
fin ▸ | custom; Comparaison: Date de fin: Période précédente / Année précédente; Favoris.

## F-50 Paramètres — `F-50-parametres-top.jpg`, `F-50-parametres-planning.jpg` (+metrics)

Action 695, settings page with **Fabrication** selected in the left app list (anatomy = G-24). Sections and current
state (nothing ticked):
- **Opérations:** ☐ Ordres de travail (?) "Traiter les opérations à des postes de travail spécifiques" · ☐
  Sous-traitance (?) "Sous-traiter la production de certains produits" · ☑ Lecteur de codes-barres "Traiter les ordres
  de fabrication à partir de l'application code-barres" + inline field **Nomenclature des codes-barres** (select,
  "Default Nomenclature") + links **→ Configurer les codes-barres des produits** · **🖨 Imprimer les codes-barres des
  commandes et des types d'opération** · ☑ Qualité "Ajouter des contrôles qualités à vos ordres de travail" + nested
  ☐ Feuille de travail qualité "Créez des feuilles de travail personnalisables pour vos contrôles qualité" · ☐
  Déverrouiller les ordres de fabrication "Autoriser les utilisateurs du module de modifier les quantités à consommer,
  sans devoir passer par une approbation" · ☐ Sous-produits "Produire des produits résiduels (A + B -> C + D)" · ☐
  Rapport de répartition des ordres de fabrication "Visualiser et allouer les quantités fabriquées".
- **Planning:** ☐ Programme directeur de production (?) "Planifier les ordres de fabrication ou les bons de commande en
  fonction des prévisions" · ☐ Délai de sécurité (?) "Planifier les ordres de fabrication plus tôt pour éviter les
  retards".
Section band: bg `#e7e9ed`, 15/500/18 `#111827`, p 11.2 16 11.2 32, h 40. Setting label 14/500, description 14/400
`#374151` at 76 % opacity; link-buttons 14/500 teal.

## F-51 Postes de travail — `F-51-workcenter-list-empty.jpg`, `F-51-workcenter-kanban-empty.jpg` (0.6)

Hidden menu (needs *Ordres de travail*); opened with `#action=mrp.mrp_workcenter_action&view_type=list` → action 675
(`mrp.workcenter`). Views **List · Kanban**. Empty state (no sample rows, plain lines): **"Créer un nouveau poste de
travail"** / "Les opérations de fabrication sont traitées dans les postes de travail. Un poste de travail peut être
composé d'ouvriers et/ou de machines, ils sont utilisés pour le calcul des coûts, la planification, la planification
des capacités, etc." Columns: Poste de travail · Code · Étiquette · Postes de travail alternatifs · Coût horaire ·
Capacité · Efficacité temporelle · Objectif TRS.

## F-52 New work centre form — `F-52-workcenter-new-form.jpg` (+metrics), `F-52-workcenter-new-tab-capacites.jpg`

Opened untouched, left with ↺ (mrp.workcenter 0 → 0). Breadcrumb "Postes de travail / Nouveau" + ☁ ↺. **Centre: 4
joined stat buttons** — TRS 0,00% (pie icon) · Perdu 0,00 Heures · Charge 0,00 Minutes · Performances 0% (bar icons);
text 12/400 over value 12/500 plum `#714b67`. No header, no h1, **no chatter**. Left: **Nom du poste de travail**
(focused input) · Étiquette · Postes de travail alternatifs?; right: Code · Heures de travail ("Standard 40
hours/week"). Tabs: **Informations générales** — separators *INFORMATIONS DE PRODUCTION* (Efficacité temporelle? 100,00
% · Capacité? 1,00 · Objectif TRS? 90,00 % · Temps de configuration 00:00 minutes · Temps de nettoyage 00:00 minutes)
and *INFORMATIONS DES COÛTS* (Coût horaire? 0,00 par poste de travail · Distribution analytique), then Description;
**Capacités spécifiques** — list Produit · UdM du produit · Capacité · Temps de configuration (en minutes) · Temps de
nettoyage (en minutes) + Ajouter une ligne.

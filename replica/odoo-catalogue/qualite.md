# Qualité — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631**, but from this app on the tab showed
Chrome's info bar → **1280 × 575** (see README). Screens + metrics in `replica/screens/qualite/` (git-ignored).
Shared chrome: `00-global.md`. **No company data here.** ID prefix: **QU-**. Models: `quality.alert.team`,
`quality.point`, `quality.check`, `quality.alert`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README. Views by URL; two look-only Nouveau (point, alert) left with ↺.
**Never clicked:** *0 Alertes qualité* / *0 Contrôles en cours* card buttons, card ⋮ items (Configuration +
colours), kanban **+ Étape** / column **+**, priority stars, statusbar stages, smart button *Contrôles qualité*.

## Incidents: none

**Counts** (`search_count`; all · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| quality.point | 0 · 0 · 0 | 0 · 0 · 0 |
| quality.check | 0 · 0 · 0 | 0 · 0 · 0 |
| quality.alert | 0 · 0 · 0 | 0 · 0 · 0 |
| quality.alert.team | 1 · 0 · 0 | 1 · 0 · 0 |

**Empty app:** one default team, no point, check or alert.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| QU-00 | Top menus | navbar | documented | — |
| QU-01 | Vue d'ensemble (team kanban) | Vue d'ensemble | documented (+metrics) | QU-01-vue-ensemble |
| QU-10 | Points de contrôle (empty) | Contrôle qualité › Points de contrôle | documented | QU-10-points-empty |
| QU-11 | New quality point — discarded ↺ | Nouveau | documented | QU-11-new-point-form |
| QU-20 | Contrôles qualité (empty over sample rows) | Contrôle qualité › Contrôles qualité | documented | QU-20-controles-empty |
| QU-30 | Alertes qualité kanban (empty over sample cards) | Contrôle qualité › Alertes qualité | documented | QU-30-alertes-kanban-empty |
| QU-31 | New alert — discarded ↺ | Nouveau | documented (+metrics) | QU-31-new-alerte-form |
| QU-40 | Analyse › Contrôles qualité (graph, empty) | Analyse | documented | QU-40-analyse-controles-graph-empty |
| QU-50 | Équipes qualité list | Configuration › Équipes qualité | documented | QU-50-equipes-list |
| — | Produits / Variantes de produit | Produits | not captured: same product views as Inventaire / Ventes (inventaire.md, ventes.md) | — |
| — | Analyse › Alertes qualité | Analyse | not captured: same as QU-30 in graph/pivot | — |
| — | New quality check | — | not opened (no Nouveau worth it: checks come from points) | — |

---

## QU-00 Menus

Navbar: **Qualité** · **Vue d'ensemble** (direct) · **Contrôle qualité ▾** (Points de contrôle · Contrôles qualité ·
Alertes qualité) · **Produits ▾** (Produits · Variantes de produit) · **Analyse ▾** (Contrôles qualité · Alertes
qualité) · **Configuration ▾** (Équipes qualité).

## QU-01 Vue d'ensemble — `QU-01-vue-ensemble.jpg` (+metrics)

Title "Vue d'ensemble qualité" + gear, no Nouveau, pager `1-1 / 1`, no view switcher. Team card 608×250 (2 per row)
with a coloured left border (red here), name bold top-left, ⋮ top-right (Configuration + colour picker); primary
button **0 Alertes qualité** and teal link **0 Contrôles en cours**. Search: custom filter / custom group only.

## QU-10 / QU-11 Points de contrôle

List (views List · Kanban): ☐ · Référence · Titre · Produits · Opérations · Contrôle par · Type · Équipe · toggle.
Empty state (no sample rows): "Aucun point de contrôle qualité trouvé" / "Les points de contrôle qualité définissent
les contrôles de qualité qui doivent être réalisés à chaque opération, pour vos différents produits." Search: Archivé ·
custom; Regrouper par Type de test · Équipe · Responsable · custom.
**New form**: outline **Nouveau** button, breadcrumb + ☁ ↺, smart button **Contrôles qualité 0** (✔ icon) centred;
sheet title "Nouveau" (33.6/500); left Titre (focused input) · Produits ? · Catégories de produits ? · Opérations ·
Responsable; right Contrôle par ? (Produit) · Fréquence des contrôles (Tous) · Type ? (Pass - Fail) · Équipe (default
team); tabs **Instructions** ("Décrivez le contrôle qualité à effectuer...") · **Message en cas d'échec** · **Notes**.

## QU-20 Contrôles qualité

List (views List · Kanban · Pivot · Graphique · Activity): Référence · Produit · Lot/série · Date de vérification ·
Vérifié par · Statut (badges À faire grey-teal, Échec red, Réussite green on sample rows). Empty state "Aucun
contrôle qualité trouvé" / "Définissez des points de contrôle qualité afin de générer automatiquement des contrôles
qualité à la bonne opération logistique : transferts, ordres de fabrication."

## QU-30 / QU-31 Alertes qualité

Kanban by stage (views Kanban · List · Pivot · Graphique · Calendar · Activity): columns **Nouveau · Confirmé ·
Action proposée** · folded **Résolu** · ghost **+ Étape**; sample cards (tags, title, product, 3 stars, colour flag)
behind "Créer une nouvelle alerte qualité". Search — Filtres: Mes alertes | En cours · Fait | Date d'attribution ▸ ·
Date de clôture ▸ | Activités en retard · Activités du jour · Activités futures | custom; Regrouper par: Étape ·
Responsable · Cause première · Date de création ▸ · Équipe qualité · custom.
**New alert**: statusbar Nouveau (current) · Confirmé · Action proposée · "..." ; title "Nouveau"; left Titre ·
Produit · Variante de produit · Transfert; right Équipe · Responsable (current user) · Étiquettes · Cause première ·
Priorité ☆☆☆; tabs **Description** ("Description de l'incident...") · **Mesures correctives** · **Mesures
préventives** · **Divers**. Discarded ↺.

## QU-40 Analyse › Contrôles qualité

Graph (bar) grouped by **Statut** (teal group-by facet), views Graphique · Pivot · Kanban · List; greyed toolbar
behind "Aucun contrôle qualité" over a sample chart (Échec · À faire · Réussite).

## QU-50 Équipes qualité

List (views List · Kanban): ⠿ · Nom; 1 row ("Main Quality Team"). Pager `1-1 / 1`.

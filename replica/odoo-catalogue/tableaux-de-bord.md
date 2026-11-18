# Tableaux de bord — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/tableaux-de-bord/` (git-ignored — they show company figures). Shared chrome: `00-global.md`.
**No company data here** (no figures, names). ID prefix: **TB-**. Models: `spreadsheet.dashboard`,
`spreadsheet.dashboard.group`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README "Views that write by themselves". Lists opened by
`view_type=list` URL; one look-only Nouveau left with ↺.
**Never clicked:** *Partager* (creates a share link — list B), *Modifier* (opens the spreadsheet editor), the trash
icons, drag handles, the period `<select>` and the filter inputs (no value chosen), *Ajouter une feuille de calcul*,
gear items.

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| spreadsheet.dashboard | 19 · 0 · 0 | 19 · 0 · 0 |
| spreadsheet.dashboard.group | 7 · 0 · 0 | 7 · 0 · 0 |

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| TB-00 | Top menus | navbar | documented | TB-00-menu-configuration |
| TB-01 | Dashboard viewer (default: Ventes) + search panel + global filters | Tableaux de bord | documented (+metrics) | TB-01-dashboard-ventes |
| TB-10 | Configuration › Tableaux de bord (groups list) | Configuration | documented | TB-10-groupes-list |
| TB-11 | Group form (Feuilles de calcul tab) | row | documented (+metrics) | TB-11-groupe-form |
| TB-12 | New group form — discarded ↺ | Nouveau | documented | TB-12-new-groupe-form |
| — | Spreadsheet editor (*Modifier*) | — | not opened: edit mode of a live dashboard file | — |
| — | *Partager* | — | not clicked: creates a public share | — |

---

## TB-00 Menus — `TB-00-menu-configuration.jpg`

Navbar: **Tableaux de bord** · **Tableaux de bord** (direct) · **Configuration ▾**: Tableaux de bord (single item, no
section header).

## TB-01 Dashboard viewer — `TB-01-dashboard-ventes.jpg` (+metrics)

- Client action, **no view switcher, no pager, no search box**. Control panel 116 high (taller than usual), holds:
  breadcrumb "Tableaux de bord" (16.8/400, left, vertically centred), then a 3 × 3 grid of **global filters** as
  underlined inputs (b-bottom `#e7e9ed`, 201–217 wide, 14/400): period select **Les 90 derniers jours ▾ ✕** · Pays ·
  Produit / Client · Catégorie · Équipe commerciale / Vendeur · Source · Médium (these filters depend on the
  dashboard). Right: secondary button **⟨share icon⟩ Partager** (white bg, 91×32).
- Period options: Sélectionner la période... · Année jusqu'à ce jour · Les 7 derniers jours · Les 30 derniers jours ·
  Les 90 derniers jours · Les 180 derniers jours · Derniers 365 jours · Les 3 dernières années.
- **Search panel** left, 200 wide (p 0 8 48 24, right border `#d8dadd`): one section per dashboard group, header in
  caps bold (`<b>`, p-top 24), items 29 high (p 4 8 4 12); active item teal `#017e84` on `#e6f2f3`, others `#111827`.
  Groups and dashboards: **VENTES** Ventes · Produit · Point de Vente | **CRM** Pistes · Pipeline | **FINANCE**
  Comptabilité · Facturation · Benchmark · Notes de frais | **LOGISTIQUE** Achats · Fournisseurs · Quantités
  disponibles · Flux d'inventaire · Fabrication | **PROJET** Tâches · Feuilles de temps · Assistance |
  **RESSOURCES HUMAINES** Employés · Paie. (Group *Site web* has no dashboard shown.)
- Body: read-only o-spreadsheet canvas (1080 wide) with own scrollbars: KPI tiles (grey `#f2f2f2`-ish, title 18,
  big number centred, red ↓ % "depuis la période précédente"), section titles in teal with a black rule under them,
  line chart "Ventes mensuelles", then "Meilleurs devis" / "Meilleures commandes clients" tables. Content = a
  spreadsheet, so pixel copy means re-rendering the grid, not HTML.

## TB-10 Groupes list — `TB-10-groupes-list.jpg`

Title **Tableaux de bord** (model `spreadsheet.dashboard.group`), Nouveau · gear · search · pager `1-7 / 7`.
Columns: ☐ · ⠿ handle · **Nom** · optional-columns toggle. Rows: Ventes · CRM · Finance · Logistique · Projet · Site
web · Ressources humaines. Search dropdown: no preset filters — only *Ajouter un filtre personnalisé*; Regrouper
par: custom group select (Créé le · Créé par · Mis à jour le · Mis à jour par · Nom · Séquence); Favoris: Enregistrer
la recherche actuelle. Gear: Importer des enregistrements · Tout exporter · Connaissances · Feuille de calcul.

## TB-11 Group form — `TB-11-groupe-form.jpg` (+metrics)

Breadcrumb "Tableaux de bord / Ventes" + gear (Dupliquer · Supprimer) + Knowledge bookmark icon + pager `1 / 1`.
Sheet: name 33.6/500 with teal **FR** translate marker on the right; one notebook tab **Feuilles de calcul** (active
tab: top border `#714b67`). Inline list: ⠿ · **Nom** · **Groupe** (many2many tags, grey pill `#e6dddd`, 13/400, e.g.
"Vente / Administrateur") · right **✎ Modifier** (teal link-button 14/500) + 🗑. Footer link **Ajouter une feuille de
calcul**. No chatter.

## TB-12 New group — `TB-12-new-groupe-form.jpg`

Breadcrumb "Tableaux de bord / Nouveau" + gear + ☁ / ↺ (shown from the start). Empty name input with teal underline
(focused), FR marker, empty *Feuilles de calcul* list with "Ajouter une feuille de calcul" and 4 empty striped rows.
Discarded with ↺ → back to the list.

# Feuilles de temps — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/feuilles-de-temps/` (git-ignored — they show the user's photo/name). Shared chrome: `00-global.md`.
**No personal data here.** ID prefix: **FT-**. Model: `account.analytic.line` (timesheet lines).
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README + brief extras (no timer, no timesheet line). Views by URL.
**No key was pressed on the grid pages** (the grid starts the timer on Enter / [a] and adds time on Shift+A).
**Never clicked:** **▶ LANCER** (timer), *Ajouter une ligne*, *Valider* (control panel and form), grid cells, the
form statusbar, gear items (Feuilles de temps · Dupliquer · Supprimer · Valider · Remettre en brouillon), list
**Nouveau** (would open an inline editable line), settings fields.

## Incidents: none

**Counts** (`search_count`; all · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| account.analytic.line | 2 · 0 · 0 | 2 · 0 · 0 |

**Almost empty app:** 2 old lines (0 h), nothing to validate.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| FT-00 | Top menus | navbar | documented (labels from menu tree) | — |
| FT-01 | Mes feuilles de temps — grid (week), timer bar, empty state | Feuilles de temps › Mes feuilles de temps | documented (+metrics) | FT-01-mes-feuilles-grid-empty |
| FT-02 | Toutes les feuilles de temps — list | Feuilles de temps › Toutes les feuilles de temps | documented | FT-02-toutes-list |
| FT-03 | À valider — grid, facets Mon équipe + Brouillon, empty | À valider › Semaine dernière | documented | FT-03-a-valider-grid-empty |
| FT-10 | Timesheet line form (Brouillon) | URL id | documented (+metrics) | FT-10-ligne-form |
| FT-20 | Analyse › Par employé (pivot) | Analyse | documented | FT-20-analyse-par-employe-pivot |
| FT-21 | Feuille de temps / Présences (pivot) | Analyse | documented | FT-21-presences-pivot |
| FT-90 | Paramètres › Feuilles de temps | Configuration › Configuration | documented (labels) | FT-90-parametres |
| — | Par projet / Par tâche / Par type de facturation, Le mois dernier / Toutes (à valider) | Analyse, À valider | not captured: same pivot / grid as FT-20 / FT-03 with another group-by / period | — |
| — | New timesheet line | Nouveau | not opened: brief "never start a timesheet line" (list Nouveau = inline line, grid = Ajouter une ligne dialog) | — |

---

## FT-00 Menus

Navbar: **Feuilles de temps** (dark-blue clock icon) · **Feuilles de temps ▾** (Mes feuilles de temps · Toutes les
feuilles de temps) · **À valider ▾** (Semaine dernière · Le mois dernier · Toutes les feuilles de temps) ·
**Analyse ▾** (`#`Feuilles de temps: Par employé · Par projet · Par tâche · Par type de facturation; Feuille de temps
/ Présences) · **Configuration ▾** (Configuration = settings).

## FT-01 Mes feuilles de temps — `FT-01-mes-feuilles-grid-empty.jpg` (+metrics)

- Control panel: primary **Ajouter une ligne** (instead of Nouveau) · title + gear · search (no facet) · views
  **Grille** (default) · List · Kanban · Tableau croisé dynamique · Graphique.
- **Timer bar** under the control panel: dark-plum button **▶ LANCER** (bg `#52374b`) + two hint lines "Appuyer sur
  **Enter** ou [a] pour lancer le minuteur" / "Appuyer sur **Shift** + [A] pour ajouter 0 min".
- **Grid header**: left cell **Aujourd'hui** · **← Semaine ▾ →**; 7 day columns "lun., / nov. 16" (2 lines, grey,
  centred; today column tinted light teal); last column **Heures** on grey. Rows below.
- Empty state over sample rows (letter avatars a, b, c… + fake project/task names, hours): smiling document,
  "No timesheets found. Let's create one!" / "Keep track of your working hours by project every day and bill your
  customers for that time." (**English text in this FR build** — keep as is).
- Search — Filtres: Mes projets · Mes tâches | Facturé à un prix fixe · Facturé sur des feuilles de temps · Facturé
  sur des jalons · Facturé manuellement · Non facturable | Brouillon · Validé | Date ▸ | custom. Regrouper par:
  Date ▸ · Projet · Tâche parente · Tâche · Article du bon de commande · Facture · Type de facturation · custom.

## FT-02 Toutes les feuilles de temps — `FT-02-toutes-list.jpg`

Nouveau · title + gear · pager `1-2 / 2` · views Grille · List (active) · Kanban · Pivot · Graphique. Columns: ☐ ·
**Date** · **Employé** (photo avatar + name) · **Projet** · **Tâche** (teal link) · **Description** · **Article du
bon de commande** · **Heures passées** (right, "00:00" grey) · toggle; total row bold "00:00".

## FT-03 À valider — `FT-03-a-valider-grid-empty.jpg`

Action "Feuilles de temps à valider" (title truncated "Feuilles de temps …" at 1280). Buttons: primary **Ajouter une
ligne** (wraps on 2 lines) + primary **Valider**. Default facets **Mon équipe** + **Brouillon**. Views Grille · List
· Kanban. Grid on last week (nov. 9–15), rows grouped by employee (letter avatar). Empty state "Aucune feuille de
temps à valider" / "Vérifiez que vos employés ont correctement rempli leurs feuilles de temps et que leur temps est
facturable." No timer bar here.

## FT-10 Line form — `FT-10-ligne-form.jpg` (+metrics)

Breadcrumb "Toutes les feuilles de temps / <Projet - Tâche>" + gear. Header: primary **Valider**; statusbar
**Brouillon** (current) › **Validé**. Sheet 212 high: left Projet · Tâche; right Employé ? (avatar) · Date · Heures
passées "00:00"; full-width description line under the groups. No chatter.

## FT-20 / FT-21 Analyse — pivots

- *Feuilles de temps par employé*: views Tableau croisé dynamique (default) · Graphique; toolbar Mesures ▾ · Insérer
  dans feuille de calcul · flip axes · expand all · download. Columns Total › month; measure **Heures passées**; rows
  Total › employee.
- *Feuille de temps / Présences*: measures **Heures de présence** · **Heures des feuilles de temps** · **Différence
  d'heures**; rows by month.

## FT-90 Paramètres › Feuilles de temps — `FT-90-parametres.jpg`

**Encodage de temps**: Méthode d'encodage "Unité de temps utilisée pour encoder vos feuilles de temps" (◉ Heures /
Minutes · ○ Jours / Demi-jours) · Arrondi du temps "Arrondi appliqué lors du suivi de votre temps à l'aide du
minuteur" (Durée minimale [15] min · Arrondir [15] min). **Contrôle des feuilles de temps**: ☑ Employee Reminder /
☑ Approver Reminder (English labels in this build) with French descriptions and "Fréquence [n] jours [après la fin de
la semaine ▾ | après la fin du mois]". **Facturation**: Facturation du temps "Vendre des services et facturer les
heures de travail" → link Configurer vos services · Politique de facturation (Facture: Toutes les feuilles de temps
enregistrées · Feuilles de temps validées uniquement) · Objectif de taux de facturation. **Congés**: Congés "Générer
des feuilles de temps pour des demandes de congé validées et des jours fériés" (Projet · Tâche).

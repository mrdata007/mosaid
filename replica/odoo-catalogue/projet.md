# Projet — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/projet/` (git-ignored — they show project / customer names). Shared chrome: `00-global.md`.
**No company data here.** ID prefix: **PR-**. Models: `project.project`, `project.task`, `project.tags`,
`mail.activity.type`, `mail.activity.plan`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README "Views that write by themselves" + brief extras (no timer).
Views by URL; records by URL id; one look-only Nouveau task (↺) and the *Créer un projet* dialog (closed with
**Ignorer**).
**Never clicked / opened:** **Lancer** (task timer — would start a timesheet), project/task ★ favourites, the project
status dot dropdown items (dropdown was opened by mistake once while looking for the ⋮ menu — read only, closed with
no choice), card ⋮ items (Partager · Paramètres), *Partager en lecture seule* / *Partager en édition*, *Voir les
tâches*, the **Carte** (map) view of tasks (README: map views geocode), kanban **+ Projet** / column quick-create,
task state pill, statusbar stages, gear items (Feuilles de temps · Archiver · Dupliquer · Supprimer · Ajouter des
propriétés · Partager · Envoyer un SMS · Convertir en ticket · Convertir en tâche/sous-tâche), onboarding tour tips
(shown by themselves on the task kanban/Gantt: "Créer votre première offre d'emploi", "Créons votre premier poste…"
— not clicked, not dismissed), Gantt cells, settings checkboxes.

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| project.project | 7 · 0 · 0 | 7 · 0 · 0 |
| project.task | 9 · 0 · 0 | 9 · 0 · 0 |
| project.task.type | 54 · 0 · 0 | 54 · 0 · 0 |
| project.tags | 0 · 0 · 0 | 0 · 0 · 0 |
| account.analytic.line | 2 · 0 · 0 | 2 · 0 · 0 |

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| PR-00 | Top menus | navbar | documented | PR-00-menu-configuration |
| PR-01 | Projets kanban + search + card ⋮ | Projets | documented (+metrics) | PR-01-projets-kanban |
| PR-02 | Projets list + optional columns | switcher | documented | PR-02-projets-list |
| PR-10 | Project form, tabs Description / Paramètres | Configuration › Projets › row (URL) | documented (+metrics) | PR-10-projet-form, -parametres |
| PR-11 | *Créer un projet* dialog — Ignorer | Projets › Nouveau | documented (+metrics) | PR-11-new-projet-dialog |
| PR-20 | Toutes les tâches list (default view) + search + optional cols | Mes tâches › Toutes les tâches | documented | PR-20-taches-list |
| PR-21 | Tasks kanban (by project) | switcher | documented | PR-21-taches-kanban |
| PR-22 | Tasks Gantt (by assignee, month) | switcher | documented | PR-22-taches-gantt |
| PR-23 | Tasks calendar ("Tâches par échéance", month) | switcher | documented | PR-23-taches-calendar |
| PR-30 | Task form (tabs Description · Feuilles de temps · Sous-tâches) | URL id | documented (+metrics) | PR-30-tache-form |
| PR-31 | New task form — discarded ↺ | Nouveau | documented | PR-31-new-tache-form |
| PR-40 | Analyse des tâches (graph bar; pivot available) | Analyse | documented | PR-40-analyse-graph |
| PR-50 | Étiquettes (empty) | Configuration | documented | PR-50-etiquettes-empty |
| PR-51 | Types d'activités | Configuration | documented | PR-51-types-activites |
| PR-52 | Plans d'activité (empty) | Configuration | documented | PR-52-plans-activite-empty |
| PR-90 | Paramètres › Projet | Configuration › Paramètres | documented (labels) | PR-90-parametres |
| — | Mes tâches (personal kanban) | Mes tâches › Mes tâches | not captured separately: same board as To-do (TD-01) | — |
| — | Tasks **Carte** view | — | not opened (map view writes geocodes) | — |
| — | Pivot / Activity of tasks | switcher | not captured (anatomy = G-21 / E-03) | — |

---

## PR-00 Menus — `PR-00-menu-configuration.jpg`

Navbar: **Projet** · **Projets** (direct) · **Mes tâches ▾** (Mes tâches · Toutes les tâches) · **Analyse ▾** (Analyse
des tâches) · **Configuration ▾** (Paramètres · Projets · Étiquettes · Types d'activités · Plans d'activité).

## PR-01 Projets kanban — `PR-01-projets-kanban.jpg` (+metrics)

Nouveau · **Projets** + gear (Importer des enregistrements · Connaissances · Feuille de calcul) · search (no default
facet) · pager `1-5 / 5` · views Kanban · List. **Card** 405×137, 3 per row: ★ (yellow `#f3cc00` when favourite, grey
outline otherwise) + name 16/500 `#111827` (ellipsis) + ⋮ top right; customer line with a person icon (muted caps);
bottom: teal link "**0** Tâches" (label = the project's task name, e.g. "Tasks"), activity clock, optional allocated
time chip (green outline "01:00"), right: manager avatar tile + status circle (grey = none). Card ⋮: Partager ·
Paramètres (+ colour picker). Status dot menu: En bonne voie · En danger · En retard · En attente · Fait.
**Search** — Filtres: Mes projets · Mes favoris · Non assigné | Feuilles de temps >100% | Date de début ▸ · Date de
fin ▸ | Archivé | custom. Regrouper par: Chef de projet · Statut · Étiquettes · custom.

## PR-02 Projets list — `PR-02-projets-list.jpg`

Columns: ☐ · **Nom** (bold 500) · **Client** · **Chef de projet** (avatar + name) · status circle · teal link
**Voir les tâches** · toggle. Optional: Favori · Client · Article du bon de commande · Date planifiée · Heures
allouées · Chef de projet · Étiquettes · Statut.

## PR-10 Project form — `PR-10-projet-form.jpg` (+metrics), `PR-10-projet-form-parametres.jpg`

Breadcrumb "Projets / <name>" + gear (Feuilles de temps · Archiver · Dupliquer · Supprimer · Partager le projet).
**Smart buttons in the control-panel centre** (joined group, b `#d8dadd`): **Tâches 0** · **○ Project Status /
Définir le statut** (English label in this build) · **Collaborateurs 0**. Header bar: two primary buttons
**Partager en lecture seule** · **Partager en édition**. Sheet: ☆ + name 33.6/500 + teal **FR**; left Nom des tâches ?
(+FR) · Client · Étiquettes; right Chef de projet · Date planifiée (start → end) · Heures allouées 00:00. Tabs:
**Description** (placeholder "Description du projet...") · **Paramètres**: Compte analytique ? · Visibilité ? radios
(Utilisateurs internes invités (privé) · Tous les utilisateurs internes · Tous les utilisateurs internes et les
utilisateurs portail invités (public)) + 💡 hint "Accordez aux utilisateurs du portail accès…"; right "Créez des
tâches en envoyant un email à ?" alias @domain; sections **Gestion du temps** (Feuilles de temps) · **Ventes &
Facturation** (Facturable) · **Documents & Analytique** (Documents · Espace de travail ? · Étiquettes par défaut).

## PR-11 Créer un projet dialog — `PR-11-new-projet-dialog.jpg` (+metrics)

Modal 980 wide: title **Créer un projet** + ×; body: label Nom, big input "par ex. Fête au bureau" + FR; ☑ **Feuilles
de temps** "Encodez des feuilles de temps sur les tâches"; ☐ **Facturable** "Facturez votre temps et matériel à vos
clients"; "Créez des tâches en envoyant un email à ?" alias placeholder "par ex. Fête-au-bureau" @ "par ex.
domain.com". Footer: primary **Créer un projet** · secondary **Ignorer** (used to close).

## PR-20 … PR-23 Toutes les tâches

- Default view **List**, default facet **Tâches ouvertes**; views List · Kanban · Calendar · Gantt · Carte · Tableau
  croisé dynamique · Graphique · Activity; pager `1-7 / 7`.
- **List** columns: ☐ · ☆ · state circle · **Titre** · **Projet** (private tasks show red italic "🔒 Privé") ·
  **Assignés** · **Heures passées** · **En cours** · **Activité suivante** (clock) · **Étiquettes** · **Étape** ·
  toggle; totals row (00:00 · 0,00). Optional: ID · Projet · Client · Article du bon de commande · Assignés · Temps
  alloué · Heures passées · Heures enregistrées sur les sous-tâches · Heures totales · Heures restantes · Heures
  restantes sur le bon de commande · En cours · Date limite · Activité suivante · Mon Échéance · Étiquettes · Dernière
  mise à jour de l'étape · Étape · Étape personnelle.
- **Search** — Filtres: Mes tâches · Suivi · Non assigné | Tâches privées | Projets favoris · Tâches mises en favoris
  | Feuilles de temps 80% · Feuilles de temps >100% | Dernière mise à jour de l'étape ▸ · Date limite ▸ | Tâches
  ouvertes · Tâches clôturées | Clôturé le ▸ | Archivé | custom. Regrouper par: Assignés · Étape · Projet · Étiquettes ·
  Client | Date de création ▸ · Date d'assignation ▸ · Dernière mise à jour de l'étape ▸ · Date limite ▸ | Propriétés ▸
  | custom.
- **Kanban** grouped by project: a folded column (vertical "Privé 4" with a ↔ toggle at the left) and column
  "Interne 3"; cards: title 15.4/500, ☆ + clock bottom-left, assignee avatar + state circle bottom-right; a ghost
  column **+ Projet** at the end.
- **Gantt**: month scale, title "novembre 2026", day numbers 01…30 as column headers, today column highlighted
  (light yellow, orange border), weekends grey; rows per assignee ("Non assigné" with a person icon, user rows with
  avatar). No bars (no dated tasks).
- **Calendar** ("Toutes les tâches - Tâches par échéance"): month view with ISO week numbers in the left gutter,
  weekends shaded, mini month on the right.

## PR-30 Task form — `PR-30-tache-form.jpg` (+metrics), PR-31 new task

Breadcrumb + gear; smart button **Documents 0** (control panel centre). Header: primary **Lancer** (timer); right
the project-stage statusbar (here a single chip "Interne 3a"). Sheet: ☆ + title 33.6/500; right a pill button
**En cours** (state, r 800). Left: Projet · Assignés (avatar tags) · Étiquettes; right: Temps alloué "00:00 (0 %)" ·
Date limite. Tabs **Description** ("Ajouter des détails sur cette tâche...") · **Feuilles de temps** (list Date ·
Employé · Description · Heures passées, footer total "Heures passées 00:00") · **Sous-tâches**. Chatter below.
**New task** (PR-31): no Lancer, no smart buttons; personal-stage statusbar (Boîte de réception · Aujourd'hui · Cette
semaine · Ce mois · Plus tard · ...) on the right of the header; title placeholder "Titre de la tâche..."; Projet
shows red italic "Privé"; current user pre-assigned; only the Description tab. Discarded ↺.

## PR-40 Analyse des tâches — `PR-40-analyse-graph.jpg`

Views Graphique (default, **bar**, grouped by Projet) · Tableau croisé dynamique. Toolbar: primary **Mesures ▾** ·
**Insérer dans feuille de calcul** · bar / line / pie icons · stacked toggle · sort asc / desc. Legend on top.

## PR-50 … PR-52 Configuration lists

| ID | Title | Columns | Records | Notes |
|---|---|---|---|---|
| PR-50 | Étiquettes | Nom (sorted ▴) · Couleur | 0 | empty state over sample rows with colour squares: "Aucune étiquette trouvée. Créons-en une!" / "Utilisez les étiquettes pour catégoriser vos tâches." |
| PR-51 | Types d'activités | ⠿ · Nom · Résumé par défaut · Planifié dans · Type | 8 | Email · Appeler · Réunion · À faire · Rappel · Télécharger un document · Demander une signature · Approuver; "N jours après la date de fin de l'activité précédente" |
| PR-52 | Plans d'activité | Nom · Nombre… · Département | 0 | empty: "Ajouter un nouveau plan" |

## PR-90 Paramètres › Projet — `PR-90-parametres.jpg`

Blocks: **Gestion des tâches** — Tâches récurrentes "Générer automatiquement des tâches pour vos activités
régulières" · Dépendances de tâches "Déterminez l'ordre dans lequel réaliser vos tâches" · Étapes du projet "Suivez
l'évolution de vos projets" · Jalons "Suivez les étapes importantes devant être atteintes pour assurer le succès".
**Gestion du temps** — ☑ Feuilles de temps "Suivez le temps passé sur vos projets et tâches". **Analytique** —
Évaluations des clients "Suivez la satisfaction client sur les tâches" · Plan analytique "Suivez la rentabilité de
votre projet grâce à la comptabilité analytique. Sélectionnez le plan analytique pour les nouveaux projets :".

## Trial run — `mosaid-test-2` (2026-11-18 11:12-11:16)

**Odoo 20.0+e**, FR, **dark mode** (not changed): colours are the dark theme; sizes and radii hold for light.
Screens `replica/screens/projet/PR-T*` (+ `journeys/J04-T03-projet-empty-sample.jpg`).
ZZ-TEST data: project **ZZ-TEST Projet** (id 1), stages **ZZ À faire**, **ZZ En cours**, tasks **ZZ-TEST Tâche 1**
(id 3, dragged to ZZ En cours) and **ZZ-TEST Tâche 2**. Nothing else touched.

| ID | Screen | Status | Screen file |
|---|---|---|---|
| PR-T01 | Projets kanban with no project: sample cards at opacity 0.06 + "Aucun projet trouvé. Créons-en un !" / "Créez des projets pour organiser vos tâches. Définissez un flux de travail différent pour chaque projet." | documented | journeys/J04-T03 |
| PR-T02 | **Créer un projet** dialog: Nom (big placeholder "par ex. Fête au bureau") · Client "Sélectionner qui facturer..." · Date planifiée (range, →) · E-mail du projet ? "par ex. fete-au-bureau" @ domain · **Créer un projet** · Ignorer | documented | PR-T02 |
| PR-T03 | date range popover | documented | PR-T03 |
| PR-T04 | new project board, no stage: stage quick-create open ("Étape..." ✓ ×) + 3 ghost cards; help "Non étape pas encore de données, créons-en !" / "En panne d'inspiration ? **Voir des exemples**" | documented | PR-T04 |
| PR-T05..08 | **board of one project by stage**: columns, counters, progress bar, cards, drag between stages (works; counters 1 / 1 after) | documented | PR-T05, T07, T08 |
| PR-T06 | **quick create**: Titre de la tâche ? (placeholder "par ex. Envoyer des invitations") · Assignés · **Ajouter** · Modifier · 🗑 | documented | PR-T06 |
| PR-T09 | task state dropdown: ✓ ● En cours · ! Changements demandés (orange) · ● Approuvé (green) · ── · ⊗ Annulé (red) · ✓ Terminé (green) | documented | PR-T09 |
| PR-T10 | **task form** (20.0 layout): statusbar top right, title, Projet / Assignés · Étiquettes / Date limite, ☆☆☆ + state pill, tabs Description · Sous-tâches, "Ajouter des détails sur cette tâche…", smart button **Documents 0** in the control panel | documented | PR-T10 |

Measurements (dark theme):
- Column `.o_kanban_group` 415 wide (p `0 16 16`); header 74 high (p `8 16`); title 16.8/500/25.2; ⚙ and + round
  buttons; counter row: progress bar 287×13 r 4 bg `#3e3f47`, count 16.8/400 right (opacity 0.25 when 0).
- Stage quick-create: input 231×32 r `6 0 0 6`, focus border `#398a88`; ✓ button `#30c06e`, × button `#ff5757`
  (35×32; last one r `0 6 6 0`).
- Task card 383×73, p 8, bg `#2c2e35`, b `#3e3f47`, r 8 (cards stacked in a column: `8 8 0 0`, m `1 0 -1`);
  hover: border `#56575e`, ⋮ (39×40) and 👤+ appear. Title 15.4/500/23.1.
  **Activity clock with no activity** = `i.oi.oi-lg.text-dark` in an 18×18 `btn-link`: it takes the **body text colour**
  (`text-dark`; `#ebebeb` in dark), not a grey. Glyph 17.5 px (oi-lg). Stars 18×18 at opacity 0.25 (form: 23×23).
- State circle `.o_status` 19×19 (14×14 in the menu), r 50 %, inset ring `rgba(255,255,255,.2) 0 0 0 1px`; colours
  Changements demandés `#e39c50`, Approuvé `#22b053`.
- Quick-create box 383×185, p 14, r 8, sh `0 8 16 #0000004d`; input underline `#1cbcb1`; buttons 32 high.
- Task form: sheet r 8, p 24; title textarea 33.6/400/40.32; state button `.o_field_project_task_state_selection`
  75×32, **r 800 (full pill)**, b `#3e3f47`. Statusbar 32 high, p 2, b `#3e3f47`, **r 8**; current step bg `#3b4c52`,
  arrow shape (m-left −12.2), shows the time in the stage ("1min") in teal.
- **Notebook tabs**: nav 38 high, bottom border 1 device px `#3e3f47`, p `0 24`; tab p `8 16`, 1-device-px borders;
  active tab: text = primary (`#c175ad` in dark), side borders `#3e3f47`, bottom = sheet colour, r `6 6 0 0`, plus a
  **3 px primary bar on top** (`::after`, `#c175ad`); inactive tab bg `#3e3f47`.
- Date popover (PR-T03): `.o_popover` 297×303, bg `#3e3f47`, b `#56575e`, **r 12**, sh `0 8 16 #0000004d`, arrow
  16×8; picker p 8, gap 8; header ‹ › buttons 30×32 + month "nov. 2026" 85×32 (14/500, opacity 0.75); day cells
  **35×35**, 13/400; weekday row + ISO week column 13/700 on bg `#3e3f47`; other-month days `#b3b4b8/0.76`;
  **today = 26×26 circle bg `#cb2f2f`, text #fff 13/700**, centred in the cell.

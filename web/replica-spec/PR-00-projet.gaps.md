# PR-00 Projet — gaps (W8, 2026-11-18)

References: `replica/screens/projet/PR-*.jpg` (Odoo 17, account `mon-atelier1`). The board of one project by stage
(PR-T04 … PR-T10) was captured on the Odoo 20 trial in dark mode: **behaviour only**, no gate spec for it.

## Gates (npm run e2e:replica, PR specs, 2026-11-18)

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| PR-01-projets-kanban | pass | 12.3 % | 12.3 % | (c) generic kanban card: no star, no ⋮, no "N Tâches" teal link, no manager tile / status dot at the bottom (ours: customer · open tasks, our lifecycle pill); 3 invented projects vs 5 in the reference (data); (b) systray |
| PR-10-projet-form | pass | 28.3 % | 33.9 % | (c) our lifecycle statusbar (Brouillon · Accepté · Clôturé + Clôturer / Annuler) where the reference has only the two share buttons; smart buttons Devis / Commandes / Factures / Documents (M-PR-61) instead of Project Status; Avancement field; tabs Feuilles de temps / Bilan / Journal; reference record is an empty draft (data); (b) systray |
| PR-11-new-projet-dialog | pass | 54.5 % | 56.5 % | (c) our Client row (Odoo 20 dialog has one, Odoo 17 does not); the FR language chip; text of the placeholders (data); the dialog's rows sit about 15 px higher than the reference (the Client row is extra); the kanban behind it (data) |
| PR-30-tache-form | pass | 23.9 % | 39.4 % | (c) the state is our "État" selection field (the reference's pill top right) and the project-stage chip of the statusbar is not drawn; Heures passées / Prioritaire fields; the Documents smart button is a stub without count (tasks.get has no document count); task data (title, assignees, dates) |

Reasons as in the README: (a) company background image, (b) systray icons, (c) a difference by design or by data
we do not have, (d) our icons.

## Stubs (replica build only)

- Menus: Paramètres (PR-90), Types d'activités (PR-51), Plans d'activité (PR-52).
- Project: favourite star, Partager en lecture seule / en édition, the Paramètres tab (analytic account, visibility,
  e-mail alias), Date planifiée, Collaborateurs smart button, gear (Feuilles de temps · Archiver · Dupliquer ·
  Supprimer), list column Favori; create dialog: Feuilles de temps / Facturable boxes, e-mail alias.
- Search: Mes favoris, Non assigné, Archivé (projects); group-by Étiquettes (projects), Assignés (tasks).
- Task: Lancer (timer, never started), favourite star, Documents smart button, gear (Archiver · Dupliquer).
- Not drawn at all: Gantt (PR-22, no view type), Carte (map view writes geocodes), card ⋮ menus, the quick-create
  "Modifier" button, the stage's progress bar (no per-state counts per column in tasks.aggregate by stage).

## Missing ops / fields (asked of the server lane)

- `timesheets.get` (FT-10 reads the line from the lists already loaded, else the latest 80 lines: an older line
  opened by a deep link shows "not found").
- `tasks.get` document count (task "Documents N" smart button).
- `tasks.list` group-by assignee / tag; `projects.list` group-by tag.
- `tasks.aggregate` by stage x state (the column progress bar of PR-T05) and pivot / graph dimensions (PR-40 is a
  page with the server's counts per project and per state, not Odoo's graph view).
- `tasks.calendar` takes no filter or search (the calendar shows the search facets as "not applied").
- Project planned dates, favourites, visibility, e-mail alias: no column in the database.

# Projet  (app tile "Projet"; code folder `projets`)
> Function test 2026-12-11 · commit tested `8af909836` · table rows: ✅ 23 · ❌ 0 · ⚠️ 0 · — 1

Menu: Projets / Mes tâches › (Mes tâches / Toutes les tâches) / Feuilles de temps › (Toutes les feuilles de temps / À valider / Par employé) / Analyse › (Analyse des tâches) / Configuration › (Paramètres / Projets / Étiquettes / Types d'activités / Plans d'activité)

Source: `web/src/apps/projets/`, labels `i18n/fr/projet.json`, routes `/a/projet/<action>`. Every member reads projects, tasks, stages and tags; writes are the server's (`projects.manage`, `projects.close`, `tasks.manage`, `timesheets.log`, `timesheets.approve`, `costs.view`). The Odoo-reference buttons that have no database (favourite star, share, Gantt, archive, duplicate...) are stubs shown in the replica build only. Replica-only menu entries: Paramètres, Types d'activités, Plans d'activité (no screen defined).

## Projets — projects  (route /a/projet/projets)
Views: kanban (default; card = project, "n tâche(s) ouverte(s)", status badge; a card opens the project's board) and list. Columns (list): ★ Favori (stub), Nom, Client, Chef de projet, Heures allouées (hidden by default), Heures passées (shown optional), Base des coûts (marker "Valorisé TTC (avant le …)" / "Passé en hors taxes le …"), Avancement (badge: En bonne voie, À risque, En retard, En attente, Terminé), Statut (Brouillon / Accepté / Clôturé / Annulé). Filters: Mes projets, En cours, Brouillon, Accepté, Clôturé, Annulé, Mes favoris (stub), Non assigné (stub), Archivé (stub). Group by: Chef de projet, Statut, Avancement, Client, Étiquettes (stub). Search: Projet, Client. Empty states: "Aucun projet pour l'instant." with "Choisissez « Nouveau » pour créer le premier projet." or the filter explanation with **Retirer le filtre**.
Buttons on the list: **Nouveau** (`projects.manage`) opens the dialog "Créer un projet" (`?new=1`). Without the right: "Vous pouvez consulter les projets. Une personne autorisée à gérer les projets peut en créer un."

### Dialog: Créer un projet
Fields: **Nom** (placeholder "par ex. Cuisine villa"), optionally a customer (select of active customers). Replica build only: ticks Feuilles de temps / Facturable and the e-mail alias box (inert). Buttons **Créer un projet** (`projects.create`; opens the project's task board) / **Annuler**. A won tender can open a new project already filled (name, description, customer; navigation state `prefill` from Marchés › Prochaine étape).

### Record: Projet — states: Brouillon → Accepté → Clôturé (side exit Annulé; Clôturé → Rouvrir → Accepté)  (route /a/projet/projets/<id>)
Fields: Nom (title), Nom des tâches (label, default "Tâches"), Client, Étiquettes, Chef de projet, Dates prévues (stub), Heures allouées (h:mm), Avancement (Définir le statut / En bonne voie / À risque / En retard / En attente / Terminé = `projects.set_health`), Description. Tabs: **Description**, **Paramètres** (stub), **Feuilles de temps** (`timesheets.log`: lines of the job; link **À valider** to the validation list when `timesheets.approve` and project not frozen), **Bilan** (`costs.view` and the server allows costs), **Journal** (`projects.manage`). Banners: "Projet annulé : <motif>", "Projet clôturé : lecture seule. Rouvrez-le pour le modifier." (a closed or cancelled project is read-only).
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Accepter (primary) | state Brouillon, `projects.manage` | dialog "Accepter le projet": **Prix de vente TTC**, **Dont TVA** (VAT cannot exceed the price). `projects.accept`: the sale price freezes the project's budget | state Accepté | ✅ |
| Clôturer (primary) | state Accepté, `projects.close` | dialog "Clôturer le projet" ("Le projet passera en lecture seule. Vous pourrez le rouvrir."). Refused when a manufacturing run is still open or hours wait for validation (`project_not_closable`): then the button is disabled and, with `timesheets.approve`, the link **Voir les heures à valider** appears | state Clôturé; or Projet › À valider (filtered on this project) | ✅ |
| Annuler le projet | state Brouillon or Accepté, `projects.close` | dialog with required **Motif**; `projects.cancel` | state Annulé (banner shows the reason) | ✅ |
| Rouvrir | state Clôturé, `projects.close` | confirm "Rouvrir le projet" (back to Accepté, editable again); `projects.reopen` | state Accepté | ✅ |
| Partager en lecture seule / Partager en édition | replica build only | stubs | — | ✅ |
| Gear menu: Feuilles de temps, Archiver, Dupliquer, Supprimer | replica build only | stubs (no op) | — | ✅ |
| Tâches (smart button, count) | always | opens the project's task board | Projet › board (/a/projet/taches-projet?p=) | ✅ |
| Chantier (smart button) | the project has a chantier the person may see | opens the site | Chantiers › Chantier record | ✅ |
| Fabrication (smart button, count of runs) | runs exist and the person has `production.manage` or `production.confirm` | opens the runs of this project (every state) | Fabrication › Ordres de fabrication filtered on the project | ✅ |
| Devis / Commandes / Factures (smart buttons, counts) | when the counts are sent (Ventes rights) | inert counters | — | ✅ |
| Documents (smart button, count) | always | inert counter | — | ✅ |
| Collaborateurs | replica build only | stub | — | ✅ |

Tab **Bilan** (`costs.view`): table Prévu / Réel for Matières, Main-d'œuvre, Frais généraux, Autres coûts, Coût total; detail lines "Feuilles de temps validées", "Étapes pointées", "Pointage chantier validé"; "Prix de vente TTC", "Marge brute", "Budget" ("Pas encore figé (projet en brouillon)"). Sub-section "Autres coûts par type": each cost line (source Facture fournisseur / Dépense / Passage en hors taxes) is a link to its source record when the web has a screen and the person may open it; a **Type de coût** select per line (Par défaut, Matières, Sous-traitance, Matériel, Transport, Frais bancaires, Pénalités, Autre) with `projects.assign_run` and project not frozen (`projects.set_cost_kind`). Empty "Aucun autre coût sur ce projet."
Tab **Journal** (`projects.manage`): paged feed (Projet créé / accepté / clôturé, Note, Tâche créée / terminée / annulée, Devis, Bon de commande, Livraison validée, Facture validée, Avoir validé, Facture fournisseur, Avoir fournisseur, Dépense, Fabrication lancée / clôturée, Document); each row opens its source record when possible.

## Mes tâches / Toutes les tâches — tasks  (routes /a/projet/mes-taches, /a/projet/taches)
Mes tâches: tasks assigned to my employee (default filters Mes tâches + Tâches ouvertes); views kanban (default), list, calendar. Toutes les tâches: default Tâches ouvertes; views list (default), kanban, calendar. Columns: ★ (stub), Titre, Projet, Assignés, Heures passées, Temps alloué (hidden), Date limite, Étape/État. Filters: Mes tâches, Non assigné, Prioritaires, En retard, Tâches ouvertes, Tâches clôturées, Archivé; group by: Assignés (stub), Étape, Projet, Priorité; search Tâche, Projet. Calendar = "Tâches par échéance" (by Date limite, up to 92 days per request). The reference's Gantt, map, pivot, graph and activity views are not built.
Buttons on the list: **Nouveau** (`tasks.manage`) opens the task form. Empty states: "Aucune tâche pour l'instant." ("Ouvrez un projet et ajoutez une tâche dans une colonne de son tableau, ou choisissez « Nouveau »") with **Voir les projets**.

### Record: Tâche  (route /a/projet/taches/<id> or /a/projet/mes-taches/<id>)
Fields: Titre de la tâche, Projet (open projects), Tâche parente (read only), Assignés (employees), Étiquettes, Étape (when a project is set), Temps alloué (h:mm), Heures passées (read only), Date limite, Prioritaire (Normale / Prioritaire), Description. Banner "Tâche annulée : elle ne compte plus dans les tâches ouvertes." States: En cours, Changements demandés, Approuvé, Terminé, Annulé (the column IS the task's status; a closing stage makes it Terminé). Tabs: **Description**, **Feuilles de temps** (`timesheets.log`), **Sous-tâches** (top-level tasks only).
| Button / link | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Lancer (primary) | saved task | stub | — | ✅ |
| Documents (smart button) | always | stub | — | ✅ |
| Gear: Archiver, Dupliquer | saved task | stubs | — | ✅ |
| Tab Feuilles de temps: form "Ajouter une ligne" (Date, Employé (Moi), Heures passées h:mm, Description) | `timesheets.log` | `timesheets.log`; a draft line; **Supprimer** per draft line | the line | ✅ |
| Tab Sous-tâches: **Ajouter une sous-tâche** (box "Nouvelle sous-tâche") | task has no parent | `tasks.create` with parent | new sub-task | ✅ |
| Save | `tasks.manage` | `tasks.create` / `tasks.update` / `tasks.set_stage` | — | ✅ |

## Tableau d'un projet — board  (route /a/projet/taches-projet?p=<projectId>; no menu entry, opened from a project card or the "Tâches" smart button)
Breadcrumb Projets › <project>. Kanban by stage (columns from `task_stages.list`, each its own task list). Cards: title (link → task record), priority dot, assignees faces, sub-task count, hours. Read-only if the person lacks `tasks.manage` or the project is closed/cancelled ("Projet clôturé ou annulé : le tableau est en lecture seule.").
| Button / gesture | When | What it does | Test |
|---|---|---|---|
| Drag a card to another column / position | `tasks.manage`, project open | `tasks.set_stage`; a refusal puts the card back ("Déplacement refusé : la carte reste à sa place.") | ✅ |
| + (in a column header) "Créer une tâche" | `tasks.manage` | quick create: "Titre de la tâche" + **Ajouter** / cancel; `tasks.create` in that stage | ✅ |
| ⚙ (column header) | project open | dialog "Modifier l'étape": Nom de l'étape, "Repliée dans le tableau", "Étape de clôture" (a task dropped there becomes Terminé, one leaving it returns En cours; existing tasks unchanged) — `task_stages.save` | ✅ |
| + Étape (after last column) | project open | box "Étape…" + **Ajouter** — `task_stages.save` | ✅ |
Empty: "Aucune étape pour l'instant. Créez-en une."

## Feuilles de temps — timesheets
- **Toutes les feuilles de temps** (/a/projet/feuilles; `timesheets.log`): list (Date, Employé, Projet, Tâche, Description, Heures, Coût (needs `costs.view`, hidden), Étapes (badge "Étapes le même jour": overlap warning, not a block), Coût horaire (badge "Coût horaire non renseigné" = this line counts 0 in project cost), Statut Brouillon/Validé). Filters Mes feuilles de temps, Brouillon, Validé, Chevauchement avec des étapes; group by Employé, Projet, Tâche, Date, Statut; search Employé, Projet, Description. **Nouveau** (`timesheets.log`).
- **À valider** (/a/projet/a-valider; `timesheets.approve`): same list, filter Brouillon by default. Select several rows, then the selection action **Valider** (`timesheets.approve`): dialog "Valider les feuilles de temps" ("Une ligne validée est figée et compte dans le coût du projet.") = `timesheets.validate`; toast "n ligne(s) validée(s)".
- **Par employé** (/a/projet/par-employe; `timesheets.log`): read only, Employé / Projet / Heures / Heures validées (`timesheets.aggregate`).
### Record: Ligne de feuille de temps — states: Brouillon → Validé  (route /a/projet/feuilles/<id>)
Fields: Date (not in the future), Employé (default Moi), Projet, Tâche, Heures passées (h:mm, 0:01 to 24:00), Description, Coût (read only, costs.view), Validé par (when validated). Banners: overlap with steps ("Cet employé a aussi pointé des étapes ce jour-là : vérifiez qu'il n'y a pas de double comptage."), no hourly cost ("cette ligne compte pour 0 dans le coût du projet"). A validated line is locked (padlock badge; "Cette ligne est validée : elle ne peut plus être modifiée.").
| Button | When | What it does | Test |
|---|---|---|---|
| Valider (primary) | draft line, `timesheets.approve` | `timesheets.validate` for this line: frozen, counts in project cost | ✅ |
| Supprimer (gear, confirm "Supprimer cette ligne en brouillon ?") | draft line the person may edit | `timesheets.delete_draft` | ✅ draft line deleted |

## Analyse des tâches  (route /a/projet/analyse)
Page with two tables: "Tâches par projet" and "Tâches par état" (counts), "Aucune tâche pour l'instant." when empty. No buttons.

## Configuration
- **Projets** (/a/projet/config-projets; `projects.manage`): the same project list/kanban/form as the first entry.
- **Étiquettes** (/a/projet/etiquettes; `projects.manage` to edit; everyone reads): table Nom / Couleur (12 colours: Sans couleur, Rouge, Orange, Jaune, Cyan, Violet, Saumon, Turquoise, Bleu, Framboise, Vert, Lilas). **Nouveau** (control panel) and click a name open the dialog "Nouvelle étiquette" / "Modifier l'étiquette" (Nom, Couleur) = `project_tags.save`. Empty: "Aucune étiquette. Créez-en une."
- **Paramètres**, **Types d'activités**, **Plans d'activité**: stubs (replica build only; `projects.manage`, no screen defined).

## Flows
- `Projets --Nouveau (Créer un projet)--> projet Brouillon --Accepter (prix de vente TTC + TVA)--> Accepté (budget figé) --Clôturer--> Clôturé (lecture seule) --Rouvrir--> Accepté`; `--Annuler le projet (motif)--> Annulé`
- `Clôturer --refusé (fabrication ouverte ou heures à valider)--> Voir les heures à valider --> Projet › À valider --Valider--> Clôturer`
- `Projet --Tâches--> tableau --+ Étape / ⚙ / glisser--> étapes et cartes --carte--> Tâche --Feuilles de temps (Ajouter)--> ligne Brouillon --À valider › Valider--> ligne Validée --> coût de main-d'œuvre dans Bilan`
- `Projet › Bilan --Type de coût--> classe les autres coûts (factures fournisseur, dépenses)`
- `Marchés (appel d'offres gagné) --Créer le projet--> Projets (nouveau, pré-rempli)`
- `Calculateur (calcul gagné) --Affecter le budget au projet--> projet (budget)`; `--Créer les lots du chantier--> lots`
- `Chantiers --Nouveau chantier (projet existant ou nouveau)--> projet + chantier`; `Projet --Chantier--> Chantiers`; `Chantier --Projet--> Projet`
- `Projet --Fabrication--> Fabrication › Ordres de fabrication (filtrés)`; `Ordre de fabrication --Projet--> Projet`
- `Pointage (appel du chantier validé) --> Bilan: "Pointage chantier validé"`; `Poste de travail (étapes pointées) --> Bilan: "Étapes pointées"`


## Results of every check (including extra checks beyond the table rows)
- ✅ Views: kanban
- ✅ Views: list
- ✅ Filters
- ✅ Group by
- ✅ Search
- ✅ Nouveau
- ✅ Annuler (dialog Créer un projet)
- ✅ Accepter (primary)
- ✅ Accepter: VAT cannot exceed the price
- ✅ + (in a column header) "Créer une tâche"
- ✅ Drag a card to another column / position
- ✅ + Étape (after last column)
- ✅ ⚙ (column header)
- ✅ Drag to a closing stage makes the task Terminé
- ✅ Drag refused puts the card back
- ✅ Tab Feuilles de temps: form "Ajouter une ligne"
- ✅ Tab Sous-tâches: Ajouter une sous-tâche
- ✅ Save
- ✅ Lancer (primary)
- ✅ Documents (smart button) [task]
- ✅ Gear: Archiver, Dupliquer
- ✅ Tab Feuilles de temps (project)
- ✅ Clôturer (primary): refused while an hour line waits
- ✅ À valider: Valider (selection action)
- ✅ Tab Bilan (costs)
- ✅ Clôturer (primary)
- ✅ Rouvrir
- ✅ Annuler le projet
- ✅ Tâches (smart button, count)
- ✅ Fabrication (smart button, count of runs)
- ✅ Chantier (smart button)
- ✅ Devis / Commandes / Factures (smart buttons, counts)
- ✅ Documents (smart button, count)
- ✅ Partager en lecture seule / Partager en édition
- ✅ Gear menu: Feuilles de temps, Archiver, Dupliquer, Supprimer
- ✅ Collaborateurs
- — Tab Bilan: Type de coût per cost line (data): no seeded supplier bill or expense on a project ([])
- ✅ Tab Bilan: Type de coût per cost line
- ✅ Tab Journal
- ✅ Mes tâches / Toutes les tâches: Nouveau
- ✅ Mes tâches: assigned tasks only
- ✅ Calendar (Tâches par échéance)
- ✅ Toutes les feuilles de temps: Nouveau + record
- ✅ Record Ligne: Valider (primary)
- ✅ Record Ligne: Supprimer (gear)
- ✅ Par employé
- ✅ Analyse des tâches
- ✅ Étiquettes: Nouveau / Modifier
- ✅ Configuration: Projets
- ✅ Configuration: Paramètres (stub)
- ✅ Configuration: Types d'activités (stub)
- ✅ Configuration: Plans d'activité (stub)
- ✅ Roles: production opens a project without Bilan
- ✅ Roles: production sees no Accepter / Clôturer
- ✅ Roles: ventes opens a project without Bilan
- ✅ Roles: ventes sees no Accepter / Clôturer
- ⚠️ Roles: chef_chantier opens a project without Bilan: a site chief sees only the projects of his chantiers (site row rule): a plain project answers « Aucun enregistrement trouvé »; the map says every member reads projects
- ✅ Roles: chef_chantier sees no Accepter / Clôturer

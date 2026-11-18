# To-do — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/todo/` (git-ignored — they show task titles and user names). Shared chrome: `00-global.md`.
**No personal / company data here.** ID prefix: **TD-**. Model: `project.task` without project (+ personal stages
`project.task.type` with a user).
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README. Checked first that the user's personal stages exist (7), so
opening the board could not create them. Views by URL; one record form by URL id; one look-only Nouveau left with ↺.
**Never clicked:** the circle-check (marks the to-do done), column **+** (quick create), card drag, statusbar stages,
*Ajouter une ligne*, *Vue* row button, *Planifier une activité*, gear items (Archiver · Dupliquer · Supprimer ·
Convertir en tâche), chatter buttons, *Abonné(e)*.

## Incidents: none

**Counts** (`search_count`; all · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| project.task | 9 · 0 · 0 | 9 · 0 · 0 |
| project.task.type | 54 · 0 · 0 | 54 · 0 · 0 |

## Checklist

| ID | Screen / state | Path | Status | Screens (+metrics) |
|---|---|---|---|---|
| TD-00 | Top menus | navbar | documented — **no top menus** | — |
| TD-01 | To-dos kanban (by personal stage) + search + gear | To-do | documented (+metrics) | TD-01-todos-kanban |
| TD-02 | List (grouped by stage) | switcher | documented | TD-02-todos-list |
| TD-03 | Activity view | switcher | documented | TD-03-todos-activity |
| TD-10 | To-do form | URL id | documented (+metrics) | TD-10-todo-form |
| TD-11 | New to-do — discarded ↺ | Nouveau | documented | TD-11-new-todo-form |
| — | Convertir en tâche dialog | gear | not opened (gear item = action) | — |

---

## TD-01 Kanban — `TD-01-todos-kanban.jpg` (+metrics)

- Navbar: pen icon + **To-do**, no menus. Control panel: Nouveau · **To-dos** + gear (Importer des enregistrements ·
  Connaissances · Feuille de calcul) · search with default facet **Ouvert** (filter) · views Kanban · List · Activity.
  No pager in kanban.
- Columns = personal stages: **Boîte de réception · Aujourd'hui · Cette semaine · Ce mois · Plus tard** (+ more to the
  right, horizontal scrollbar). Column 332 wide (p 0 16 16, bg `#f9fafb`): title 16.8/500 `#111827` + **+** at the
  right; grey progress bar (empty) + count 14 `#111827` (0 shown grey).
- **Card** 300×76: grey ⊙ check icon + title 15.4/500 `#111827`; activity clock bottom-right `#5f636f`. Cards stack
  with a shared border (m-bottom −1).
- **Search** — Filtres: Ouvert · Clôturé | Clôturé le ▸ | Archivé | Ajouter un filtre personnalisé. Regrouper par:
  Étiquettes · Assignés · Étape · custom (long field list incl. Étapes personnelles, Projet, Priorité…). Favoris.

## TD-02 List — `TD-02-todos-list.jpg`

Grouped by personal stage (group rows "Boîte de réception (1)" bold with ▾; pager `1-7 / 7` counts groups). Columns:
☐ · ⊙ check · **Titre** · **Assignés** (avatar + name) · **Étiquettes** · **Activités** (clock) · teal link
**Vue** at the right of each row · toggle. Each group ends with a teal *Ajouter une ligne*.

## TD-03 Activity — `TD-03-todos-activity.jpg`

Activity matrix with columns Email · Appeler · Réunion · À faire · Rappel · Télécharger un document · Demander une
signature · Approuver; no rows (no activity on open to-dos); teal **+ Planifier une activité** under the grid.

## TD-10 To-do form — `TD-10-todo-form.jpg` (+metrics)

**No sheet.** The title is an inline input **inside the breadcrumb** ("To-dos / <title>", underline `#e7e9ed`), then
the ⊙ done toggle and gear (Archiver · Dupliquer · Supprimer · Convertir en tâche); Knowledge bookmark + pager
right. First row: boxed **Étiquettes** input (placeholder) · boxed **Assignés** (avatar tag) · statusbar of personal
stages on the right (arrow chips: current = teal border on `#e6f2f3`; last chip "..." folds the rest). Below: full
width HTML body in a bordered box (300 high). Chatter under it: **Envoyer un message** (primary) · Note · WhatsApp ·
Activités | 🔍 📎 followers count · "Abonné(e)" (green). Message "Tâche créée".

## TD-11 New to-do — `TD-11-new-todo-form.jpg`

Same layout; breadcrumb title placeholder in italics "To-do sans titre", ☁ ↺ shown, stage on *Boîte de réception*,
current user pre-assigned, body placeholder "Tapez "/" pour les commandes"; chatter "Création d'un nouvel
enregistrement..." and *Suivre*. Discarded ↺ (back to the previous view).

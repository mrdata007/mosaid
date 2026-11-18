# Four new apps: Marchés publics, CRM, Drive, Projets — design and build order

*Date: 2026-11-18 · Author: Fable (architect) · Status: **proposed, waiting for Ali** · Nothing was built or run for this plan; code and catalogue were read only.*

Ali's request: "Obviously You will need to build the screens for marchés publics, Add CRM, and add a drive where the clients stores their documents safely and also Projets."

## For Ali — 9 lines

1. **Four apps, one order: Drive → Projets → CRM → Marchés publics.** Drive first because the other three (and the WhatsApp inbox) put their papers in it. Marchés last because it is the biggest and needs the other three.
2. **Drive** = a safe filing cabinet per company, in the look of the "Documents" app: folders, tags, versions, who-can-see per folder, a log of every download, files encrypted on the disk. Inbox items are filed there once handled.
3. **Projets** = the "Projet" app copied (projects, tasks by stage, time spent) on top of the project history the database already has. One Mosaid tab is added: **planned vs real cost and profit** (owner only).
4. **CRM** = the pipeline copied (cards by stage, won / lost with a reason, "Nouveau devis" goes to Ventes). Cheapest of the four. Note: your own CRM app in the reference account is empty, so it goes after Projets.
5. **Marchés publics** = no screen to copy, drawn in the same look. Two halves: **win** (tender, checklist of papers, price schedule, caution provisoire, result) and **run** (ordres de service, attachements, décomptes, cautions, avenants, penalties, receptions, days the State is late and the interest it owes).
6. **Rules checked on the official texts** (works contracts): caution définitive 3 %, retenue 1/10 capped at 7 %, penalty 1/1000 per day capped at 8 %, guarantee 12 months, payment 60 days, interest formula. Every figure is still **typed per contract from its CPS and ticked by the Checker**; nothing is hard-coded. Supplies / services rules and the list of bid papers are **not verified yet**.
7. **No scraping of marchespublics.gov.ma.** The portal's terms were not found. v1 = paste the link, drop the downloaded files.
8. **Cost now: zero.** No new service. Later costs are yours to decide: disk space for the Drive, a second place for backups, optional virus scanner (more server memory), AI reading of tender files.
9. Your decisions and the legal checks are at the end ("For Ali").

---

## 1. What exists today (checked in the repo, 2026-11-18)

| Need | Exists | Where |
|---|---|---|
| Projects: number per year, status draft / accepted / closed / cancelled, sale price, budget frozen at acceptance, real costs (materials at CMUP + labour from step taps), project link on runs and stock moves | yes | `db/migrations/0009_projects.sql`, `0023_project_lifecycle.sql` |
| Project tasks, task stages, timesheets | **no** | — |
| Opportunities, pipeline stages, lost reasons | **no** | — |
| Tenders, guarantees, décomptes, service orders | **no table** (only named in the design doc §6.12 / §8) | — |
| Files: one row per file, row security, sha256, daily caps (500 / company, 100 / person); jpeg / png / webp / pdf only, **5 MB**, three kinds (`catalog`, `material`, `document`); bytes on the server disk `<FILES_DIR>/<company>/<file>` | yes | `0040_files.sql`, `0048_file_owner.sql`, `api/src/files/{routes,store,sniff}.ts`, `api/src/config.ts` |
| Folders, tags, versions, per-folder rights, download log, quota by size, encryption | **no** | — |
| Chatter (notes, activities, followers) on 16 record types, `project` and `employee` included | yes | `0045_chatter.sql` (`app.chatter_record_type`, `app.chatter_require`) |
| Checker gate on legal text (company, customer, supplier, invoice) | yes | `0024_partners_and_checks.sql` (`text_checks`) |
| Quotes with free-text lines (`item_id` optional), server totals, quote from the cost estimate | yes | `0028_sales_documents.sql` (`app._create_quote`, `app.create_quote_from_estimate`) |
| Invoices (gap-free, immutable), payments, aging | yes | `0029`, `0033`, `0047`, `0055` |
| Employees with face photo and hourly cost | yes | `0007_production.sql`, `contract/src/ops/people.ts` |
| Web engines: list, kanban (**no drag**), form, calendar (own grid), pivot, graph, activity, chatter | yes | `web/src/views/*` (STATUS 2026-11-18) |
| Gantt, grid (timesheet week), map views | **no** | — |
| Catalogue of the screens to copy | CRM 16 ids (2 with measures), Projet 16 ids (5 with measures), Documents 11 ids (1 with measures), Feuilles de temps 8 ids (2 with measures) | `replica/odoo-catalogue/{crm,projet,documents,feuilles-de-temps}.md`, `replica/screens/…` |
| Migrations | last on `main` line: `0058`. `0059_order_lock` built on `feature/plan-4b-lock-trial`; `0060` (trial) with a running builder; `0061` reserved for the first-run set-up (lock / trial verdict, T2) | `db/migrations/` |

Design doc links: §6.11 (project history), §6.12 (tender CRM, win and run), §0 (Checker approves bids), §7.1 (owner-only costs and margins), §9 (tenders = own phase, gate: rules from the decree / CCAG and tender type chosen).

## 2. Decisions that hold for all four apps

- **Same rules as Plan 4b:** screens are view definitions on the existing engines; writes only through registry ops; fixed SQL with enum filters (`ListQuery`); French strings through the catalogue; gates 1-3 on copied screens; Mosaid-only screens ("M-" ids) have no gate against a reference, only our own baselines (gate 3) and the QA checklist.
- **Owner-only numbers stay owner-only** (costs, margins, profit, stock value, hourly cost): `costs.view`. The office and the Checker see sale prices, not costs.
- **Money and stock writes keep PIN + Checker.** New money paths in this plan: invoice from a décompte, amounts held back on an invoice. Both are REVIEW STOPs.
- **One new shared component: kanban drag.** `@dnd-kit/core` (already in Plan 4b's stack line, MIT, not installed yet) + one op per board (`*.set_stage`). Built once in the Projets slice, reused by CRM and the tender pipeline.
- **Chatter everywhere:** the new records join `app.chatter_record_type`. A new enum value cannot be used in the transaction that adds it (same reason as `0018_enum_values`), so all values are added in one small migration first.
- **Company data out of git:** fixtures use invented names; tender files, bank guarantees and décomptes used for tests stay in `C:\dev\erp-data\…`, never in the repo.

### Migration numbers

`0059` lock and `0060` trial are taken. `0061` is reserved (first-run set-up). The WhatsApp plan's `0059_inbox` / `0060_wa` are renumbered below (the lead edits that plan; it is not touched here).

| No. | File | Slice | Review |
|---|---|---|---|
| 0062 | `new_apps_enum_values` (chatter types: `drive_document`, `project_task`, `opportunity`, `tender`, `public_contract`, `guarantee`, `decompte`, `inbox_item`) | D1 | normal |
| 0063 | `drive` | D1 | **REVIEW STOP** |
| 0064 | `inbox` (was WhatsApp 0059) | S1 | **REVIEW STOP** |
| 0065 | `project_tasks_and_timesheets` | PJ1 | **REVIEW STOP** (changes a cost figure) |
| 0066 | `crm` | CR1 | normal |
| 0067 | `tenders` | MP1 | **REVIEW STOP** |
| 0068 | `public_contracts` | MP3a | **REVIEW STOP** |
| 0069 | `decomptes_and_payment_tracking` | MP3b | **REVIEW STOP** (money) |
| 0070 | `wa` (was WhatsApp 0060) | S3 | **REVIEW STOP** |

Rule: the table fixes the **order**. A Block 3 gap migration takes the next free number when its branch is cut and the rest shifts; a file is never renumbered once merged into the web branch. The lead keeps one line "next free migration" in `STATUS.md`.

---

## 3. Drive ("Documents")

**Goal:** each company keeps its papers in one safe place, finds them by folder, tag or the record they belong to, and can prove who opened what.

### Decisions

**D-1. Storage place: the server disk, behind the existing `FileStore`, plus a second copy elsewhere.**

| | Server disk (Nindohost VPS) | Object storage in Morocco | Object storage abroad |
|---|---|---|---|
| Fit with today's code | already built (`api/src/files/store.ts`) | new adapter (S3 API) | new adapter |
| New service to run / pay | none (disk size of the server) | one, if a Moroccan provider sells it — **not verified** | one, billed per GB per month |
| Data residency (Law 09-08) | Morocco | Morocco | transfer abroad: lawyer / CNDP, even if encrypted |
| Limits | disk fills; one machine | — | — |

Pick **server disk now**. It matches the hosting decision (DECISIONS 2026-11-17), adds no service and no legal question. The adapter boundary already exists, so moving to object storage later is one file. **Backups are the real gap:** one disk is not safe. A nightly encrypted copy must go to a second place (second Moroccan server or disk; a foreign bucket only if the lawyer accepts ciphertext abroad). Prices are not quoted here: read them on the provider's page the day the server is ordered.

**D-2. Encryption at rest: two layers.**
- Disk-level encryption on the server volume (set at deploy; protects a stolen or recycled disk).
- **App-level, per company:** each file is encrypted with AES-256-GCM (Node's built-in `node:crypto`, no library) before it touches the disk; one data key per company, itself wrapped by a master key that lives only in the server environment. Why it is worth it: backups and any future bucket hold only ciphertext; a path bug can never serve another company's readable bytes.
- Rejected: encryption in the browser (end-to-end). The server could no longer read invoices, build previews or search; it kills the inbox and the AI reading.
- Cost of this choice: **if the master key is lost, every file is lost.** Its safekeeping (two sealed copies, not in git, not in chat) is Ali's.

**D-3. Virus scan: not in v1; a strict allow-list instead.** Options: ClamAV on the same server (free software, but a permanent service using about 1 GB+ of memory, so a bigger server) vs none. v1 rule set: type decided by the file's first bytes, not its name; allowed = pdf, jpeg, png, webp, docx, xlsx, csv, txt; **refused** = anything executable, macro files (docm, xlsm), zip, html, svg; only images and PDFs are ever shown in the page, everything else is download-only with `Content-Disposition: attachment` and `nosniff`. The server never opens or runs a file. Revisit the scanner the day public share links exist. **Ali's call.**

**D-4. Size and quota.** Drive files up to **25 MB** [Call] (tender plans and scanned files pass; today's 5 MB stays for photos and the inbox). Upload is streamed to a temporary file while hashing, never held in memory. Quota **by bytes per company**, set by the plan (numbers are Ali's with the price list; proposal: trial 1 GB). Over quota -> `quota_exceeded`, nothing stored. The daily count caps stay as the spam brake.

**D-5. Rights: folder rule AND record rule, deny wins.**
- Each folder ("espace de travail") lists roles that may **read** and roles that may **write**, as the reference form does (DO-11 "Droits d'accès"). A folder with no rule takes its parent's. Owners always pass.
- A document linked to a record (an invoice, a marché, an employee) is visible only if the person may also see that record (`app.chatter_require`, read side). So a payslip filed in a badly set folder still cannot be read by someone without the HR right.
- The file route keeps its present behaviour (404 for anything the row rules hide); for kind `drive` the rule becomes "a visible document version points to this file".

**D-6. Versions, bin, retention.**
- A new upload on a document makes version n+1; old versions stay, are never changed, can be downloaded and restored (restore = a new version).
- Bin: 30 days (the reference's default, DO-90). Emptying is **not automatic**: an admin command like `purge-events`, run by us, removes the bytes.
- A document linked to a posted invoice, a payment, a marché, a guarantee or a décompte **cannot go to the bin**. Legal keeping period for accounting papers (10 years is the usual figure): **[Verify with the accountant]** before any purge of business papers is offered at all.

**D-7. Log.** `drive_events`, append-only: view, download, upload, new version, rename, move, tag, link, rights change, bin, restore, purge; who, when, which version. Read by owners and `audit.view`. Every download through `GET /v1/files/:id` of a Drive file writes one line.

**D-8. Inbox and Drive.** The inbox stays the waiting room; the Drive is the cabinet. An inbox item is **not** a Drive document while it waits (its class-based visibility in the WhatsApp plan stays the only rule). When the item is turned into a draft, linked or marked done, the pipeline files its pages as a Drive document in the matching system folder, linked to the record. "Autres" items get a button **Classer dans le Drive**. Change to the WhatsApp plan: S1 now needs D1.

**D-9. Not in v1 (drawn as stubs or dropped):** public share links (DO-22: a new door without login; later, with its own review), workflow actions (DO-21), spreadsheets (DO-23), "Demander un document", e-mail aliases, text search inside files, PDF thumbnails (v1: the picture itself for images, a type icon for the rest), zip import (comes with Marchés, own review).

### Data model — `0063_drive`

- `files`: kind adds `drive`; mime list and 25 MB limit for that kind only; new columns `enc` (`none` | `aesgcm-v1`) and `key_id`. `app.register_file` restated. Existing rows stay `none` and readable.
- `company_file_keys` (company, key id, wrapped key, created, retired): no grant to `app_user`; read only by the file service role.
- `company_storage` (company, bytes used, quota bytes): updated in the same transaction as the file row.
- `drive_folders` (id, company, parent, name, position, `system_key` null or one of `societe` / `ventes` / `achats` / `rh` / `projets` / `marches` / `inbox_classes`, archived). System folders are created with the company and cannot be deleted or moved.
- `drive_folder_access` (folder, role id, level `read` | `write`).
- `drive_documents` (id, company, folder, name, current version, owner, `linked_type` + `linked_id`, `source` `upload` | `inbox` | `generated`, `doc_type` null or a vault type, `issued_on`, `expires_on`, locked, trashed at / by, created).
- `drive_document_versions` (document, version no., file id, bytes, sha256, note, created by / at) — immutable.
- `drive_tag_categories`, `drive_tags`, `drive_document_tags` (the reference's facets: category > tag).
- `drive_events` (see D-7).
- Functions (definer, company wall first): `app.drive_level(folder)`, `app.drive_can_read(document)`; RLS on every table through them.
- Permissions: `drive.view` (open the app), `drive.upload`, `drive.manage` (folders, rights, tags, bin, restore). Template roles: owner / admin all; office view + upload; Checker view; shop phone none.

### Ops

`drive.folders.list | save | move | archive | set_access`, `drive.documents.list` (ListQuery: folder, tag, type, linked, owner, expiring, trashed) `| aggregate | get | create | new_version | rename | move | set_tags | link | unlink | lock | trash | restore`, `drive.versions.list | restore`, `drive.tags.list | save`, `drive.events.list`, `drive.usage` (bytes used / quota), `drive.record_documents { type, id }` (for the smart button "Documents N" and the chatter paperclip: this is W12b). File bytes keep going through `POST / GET /v1/files`.

### Screens

| Id | Screen | Build |
|---|---|---|
| DO-00 | Menus | live (Configuration: Espaces de travail, Étiquettes; the rest stub / drop) |
| DO-01 | Kanban + workspace panel + dark inspector (preview, details, versions, linked record, log for the owner) | live. **Catalogue gap:** inspector with a selection, preview, upload dialog were never captured: cataloguer first |
| DO-02 | List | live |
| DO-10 / 11 / 12 | Espaces de travail list and form (tabs Étiquettes, Droits d'accès, Description) | live |
| DO-20 | Étiquettes | live |
| DO-21, DO-22, DO-23 | Actions, Partages, Modèles de feuille de calcul | stub (replica build only) |
| DO-90 | Paramètres | "Délai de suppression" live; the rest stub |
| M-DO-30 | Storage meter (used / quota) in the panel foot | Mosaid |
| M-DO-31 | "Pièces de la société" view: papers with an expiry date, green / orange / red | Mosaid (used by Marchés) |
| — | Smart button "Documents N" + paperclip on every form with a chatter | live (W12b) |

### Tests (acceptance)

- DB: rights matrix (folder inherit, role read vs write, linked-record rule denies even with folder read, other company's ids, owner passes); file row hidden unless a visible version points to it; versions and events immutable for every role; quota race (two uploads at the limit, one wins); bin rules (linked-to-posted refused); system folders cannot be deleted.
- API: each allowed type accepted by its bytes, a renamed `.exe` and a macro file refused; 25 MB + 1 byte refused before the body is read in full; upload refused in read-only / blocked plan state, download allowed in read-only; encrypted on disk (the stored bytes do not contain the plain text; wrong key fails closed); same id retried = same file; download writes exactly one log line; headers on non-image files.
- Web: vitest + e2e upload -> tag -> move -> new version -> restore -> bin; a user without the folder right sees neither the card nor the file; gates 1-3 on DO-01, DO-02, DO-10, DO-11.
- Restore drill written in the deploy notes: one file restored from the backup with the key.

**Slices:** D1 API + DB (0062, 0063) — **REVIEW STOP** (files, keys, rights). D2 web. D3 attachments on every chatter form (W12b). **Size: L** (D1 M, D2 M, D3 S).

---

## 4. Projets (+ minimal timesheets)

**Goal:** see every job as a board of tasks, know who does what and how long it took, and show the owner planned vs real cost. Later the same tasks appear as picture buttons on the shop floor (L4).

### Decisions

- **The reference "project" is our existing `projects` row.** No second table. Our lifecycle (draft / accepted / closed / cancelled) stays because it freezes the budget; the reference's coloured health dot (En bonne voie · En danger · En retard · En attente · Fait) is a new, separate column.
- **Tasks are assigned to employees, not to logins.** Workers have a face and no login; the reference assigns users. The avatar shows the face photo. Accepted difference, one line in the gaps file.
- **Why timesheets at all:** today labour cost comes only from step taps on production runs. Site work, fitting and delivery for a marché have no "steps". A timesheet line (employee, project, task, day, minutes) is the missing source. `app.project_actuals` labour = step taps **+ validated timesheet lines** × the hourly cost copied on the line the day it was written. This changes an owner-only figure: REVIEW STOP with a hand-checked example.
- **Minimal means:** lines typed as hours on the task form and in a list; "to validate" list; validated lines are frozen. **Not now:** the week grid (FT-01), the timer "Lancer" (stub; the shop-floor tap of L4 will write the same lines), billing by time, the separate Feuilles de temps tile.
- **No Gantt engine** (PR-22 stub). Calendar by deadline uses the grid we have.
- Private tasks without a project = the To-do app: not here.
- Double counting guard: a line that overlaps a step tap of the same employee the same day is not refused, it is flagged in the "to validate" list.

### Data model — `0065_project_tasks_and_timesheets`

- `projects` gains: `customer_id` (if not already there — builder checks `0023` / `0028`), `manager_user_id`, `health` (enum above, null), `allocated_minutes`, `description`, `task_label`. `photo_path` keeps its NOT NULL: the web sends the shared placeholder as for customers.
- `project_tags`, `project_tag_links`.
- `project_task_stages` (company, project, name, position, folded, is_closed); three seeded per new project: À faire · En cours · Terminé.
- `project_tasks` (id, company, project NOT NULL, title, stage, state `in_progress` | `changes_requested` | `approved` | `done` | `cancelled`, priority 0 / 1, deadline, planned minutes, parent task (one level), position, description, photo path null, closed at, archived, created by).
- `project_task_assignees` (task, employee).
- `timesheet_lines` (id, company, employee, project, task null, work date, minutes > 0, note, hourly cost centimes copied, status `draft` | `validated`, validated by / at, source `manual` | `shop`, client event id). Hourly cost column not granted; read through a function behind `costs.view`.
- Chatter type `project_task`.
- Permissions: projects readable by every member as today; `projects.manage` (exists) for project writes; new `tasks.manage` (create, edit, assign, stages), `timesheets.log` (own lines; with `tasks.manage` for others), `timesheets.approve`.

### Ops

`projects.list | aggregate | get | create | update | set_health | close | cancel | reopen` (the last three wrap existing functions), `projects.sheet` (planned vs real: `costs.view`), `tasks.list | aggregate | calendar | get | create | update | set_stage | set_state | assign | archive`, `task_stages.list | save | reorder`, `project_tags.*`, `timesheets.list | aggregate | log | update | delete_draft | validate`.

### Screens

| Id | Screen | Build |
|---|---|---|
| PR-00 | Menus | live |
| PR-01 / PR-02 | Projets kanban, list | live (★ favourite stub) |
| PR-10 | Project form (Description, Paramètres) | live; share buttons, e-mail alias, analytic account = drop / stub; our lifecycle statusbar added (gaps line) |
| PR-11 | "Créer un projet" dialog | live (two tick boxes stub) |
| PR-20 | Toutes les tâches list | live |
| PR-21 | Tasks kanban | live, **with drag**. **Catalogue gap:** the board of one project by stage was never captured (only "all tasks by project"): cataloguer first |
| PR-22 | Gantt | stub |
| PR-23 | Calendar by deadline | live |
| PR-30 / PR-31 | Task form, new task (tabs Description · Feuilles de temps · Sous-tâches) | live; "Lancer" stub |
| PR-40 | Analyse des tâches | live (graph + pivot) |
| PR-50, PR-51 | Étiquettes, Types d'activités | live |
| PR-52, PR-90 | Plans d'activité, Paramètres | stub |
| FT-02, FT-10 | All timesheet lines, line form | live, under the Projet menu |
| FT-03 | À valider | live as a **list** (grid later) |
| FT-20 | Par employé (pivot) | live |
| FT-01, FT-21, FT-90 | Week grid, presence pivot, settings | later |
| M-PR-60 | Tab **Bilan**: planned vs real (materials, labour, other, total, sale price, margin), colours, owner only | Mosaid |
| M-PR-61 | Smart buttons Devis · Commandes · Factures · Marché · Documents on the project | Mosaid |

### Tests

- DB: task and stage rights per role; worker cannot edit another's line; validated line immutable for every role; hourly cost never returned without `costs.view`; `project_actuals` hand-checked case (two runs + three timesheet lines) and unchanged when there is no timesheet (existing suite green, untouched); closed / cancelled project refuses new tasks and lines; company wall.
- API: every op, every template role; `set_stage` keeps positions stable under two concurrent drags (PG16).
- Web: drag a card -> stage saved, failure puts the card back; gates 1-3 on PR-01, PR-10, PR-11, PR-30 / 31 (measured) and checklist on the rest.

**Slices:** PJ1 API + DB — **REVIEW STOP**. PJ2 web projects + tasks + drag. PJ3 web timesheets + Bilan tab. **Size: L.**

---

## 5. CRM

**Goal:** follow a prospect from first contact to a quote, on one board.

### Decisions

- **One team, no leads step, no lead mining.** Teams are already a stub in Ventes (V-06); "Générer des pistes", enrichment, predictive score, credits = `drop`.
- **A prospect is not a customer.** The opportunity holds the contact as plain text (name, company, phone, city). "Nouveau devis" needs a real customer: the form offers **Créer le client**, which goes through `customers.create` and its Checker check as today. The AI never creates a customer.
- **Quote link:** `quotes.opportunity_id` (nullable). `opportunities.create_quote` makes the draft quote in the same transaction. Winning stays a human press of **Gagné**; when a linked quote becomes an order the form shows a hint, it does not flip by itself.
- **Reps see their own cards** unless they hold `crm.view_all` (fits the distributor reps of the design doc).
- No money, no stock, no PIN.

### Data model — `0066_crm`

- `crm_stages` (company, name, position, folded, is_won); seeded Nouveau · Qualifié · Proposition · Gagné.
- `crm_lost_reasons` (seeded: Trop cher · Nous ne disposons pas de personnes/compétences · Pas assez de stock), `crm_tags`.
- `opportunities` (id, company, name, customer null, contact name / company name / phone / email / city as text, expected revenue centimes, probability bp, stage, salesperson user, priority 0-3, expected close date, source `walk_in` | `phone` | `whatsapp` | `referral` | `tender` | `other`, description, state `open` | `won` | `lost`, lost reason + note, won at / lost at, archived, position, created by) + `opportunity_tags`.
- `quotes.opportunity_id` + index; the quotes trigger allows it at creation only.
- Chatter type `opportunity` (activities = the existing chatter; "Mes activités" = existing `activities.mine` filtered).
- Permissions: `crm.view`, `crm.view_all`, `crm.manage`.

### Ops

`opportunities.list | aggregate | get | create | update | set_stage | mark_won | mark_lost | reopen | archive | create_quote`, `crm.stages.list | save | reorder`, `crm.lost_reasons.list | save`, `crm.tags.list | save`.

### Screens

| Id | Screen | Build |
|---|---|---|
| CR-00 | Menus | live (Mes devis, Clients -> Ventes screens) |
| CR-01 | Pipeline kanban: column sums, progress bar by activity state, quick add, drag, stars | live. **Catalogue gap:** quick-add card, a real card, **Perdu** dialog, **Gagné** state were never opened: cataloguer first (trial account) |
| CR-02 | Pipeline list | live |
| CR-04 | Mes activités | live |
| CR-10 | Opportunity form (Nouveau devis · Gagné · Perdu, stage statusbar, smart button Devis N, two tabs) | live; Marketing group (campagne, médium) stub |
| CR-20 | Prévision (kanban by month of expected close) | live |
| CR-21 | Analyse du pipeline (graph, pivot) | live |
| CR-31, CR-32 | Étiquettes, Motifs de la perte | live |
| CR-03, CR-30 | Équipes | stub |
| CR-22, CR-23, CR-34, CR-90 | Analyse des pistes, Activités, Plans, Paramètres | stub |
| CR-33 | Prospection de pistes | drop |

### Tests

- DB: own-cards rule vs `crm.view_all`; won / lost transitions (lost needs a reason; reopen clears it); quote created with the link, refused without a customer; archived hidden by default; company wall.
- API: every op, every role; aggregate sums = list totals (filter × search matrix, as for quotes).
- Web: drag between stages; lose with a reason; "Nouveau devis" lands on the quote form with the customer set; gates 1-3 on CR-01 and CR-10, checklist on the rest.

**Slices:** CR1 API + DB (normal review). CR2 web. **Size: M.**

---

## 6. Marchés publics (Mosaid-only)

**Goal:** a small company finds a tender, knows in one look what is missing to bid, prices it from its own cost history, and after the win follows the contract to the last dirham: what was done, what the State approved, what is held back, what is late.

### 6.1 Rules: what was verified, and where

**Read in the official text (primary source):**

| Rule | Value | Text |
|---|---|---|
| Caution définitive | 3 % of the initial amount, rounded up to the dirham, "sauf stipulations contraires du CPS"; to be set up within 20 days of the notification of approval; held until final acceptance | CCAG-T art. 15 |
| No caution provisoire asked and caution définitive not set up in time | penalty 1 % of the initial amount | CCAG-T art. 18 |
| Retenue de garantie | 1/10 of each instalment; stops growing at 7 % of the initial amount plus avenants; may be replaced by a bank caution; the CPS may waive it | CCAG-T art. 16, 64 |
| Release | caution provisoire given back once the définitive is set up; définitive and retenue released on the final acceptance report (pro rata for partial acceptances) | CCAG-T art. 19 |
| Start | ordre de service within 30 days of the notification of approval; start date at least 10 days after that order | CCAG-T art. 40 |
| Attachements | written by the contractor at least monthly; the buyer has 15 days to check / correct; the contractor 15 days to accept | CCAG-T art. 61 |
| Décomptes provisoires | at least once a month from the attachements; copy to the contractor within 10 days of signature | CCAG-T art. 62 |
| Materials on site | paid up to 4/5 of their value when the CPS has a price list for them | CCAG-T art. 64 |
| Late penalty | 1/1000 of the contract amount per calendar day (CPS may differ); capped at 8 % (initial + extra works + increase); at the cap the buyer may terminate | CCAG-T art. 65 |
| Increase / decrease in the volume of works | increase capped at 10 % of the initial volume, the contractor must warn 20 days before reaching the initial amount; decrease over 25 % gives a right to compensation | CCAG-T art. 57, 58 |
| Late payment by the buyer | interest; right to suspend after 4 months; right to ask termination after 8 months | CCAG-T art. 67 |
| Décompte définitif | contractor called to sign within 1 month of provisional acceptance; reservations within 30 days | CCAG-T art. 68 |
| Guarantee period | 12 months from the provisional acceptance report unless the CPS differs | CCAG-T art. 75 |
| Payment deadline | 60 days from "constatation du service fait" (45 to order the payment + 15 for the accountant) | décret 2-16-344 art. 2 |
| "Service fait" | to be recorded within 30 days of filing the attachements / invoice; if not, it is deemed the 31st day; works: date the attachements are signed; supplies / services: date the invoice is certified | décret 2-16-344 art. 5, 6 |
| Clock stopped | when papers are missing on the contractor's side, by registered letter | décret 2-16-344 art. 3 |
| Retenue de garantie | must be paid / caution released at the date of the final acceptance report; interest runs if not | décret 2-16-344 art. 7, 8 |
| Interest | due without any request; from the day after the deadline to the payment day; on the amount incl. VAT minus the retenue; **amount × days × rate / 365**; rate = average 3-month Treasury-bill rate of the previous quarter + 1 point, rounded up to a tenth, published each quarter by the Trésorier général on the portal | décret 2-16-344 art. 8-11 |
| Scope | State, regions, prefectures / provinces, communes and listed public bodies | décret 2-16-344 art. 1 |

**From secondary sources only (press, law-firm notes, a specialist blog) — [Verify in the text before building]:**
- The decree in force is **décret n° 2-22-431 of 8 March 2023**, in force since **1 September 2023**, replacing décret 2-12-349. Consistent across sources; the official PDF could not be opened today.
- Caution provisoire: an amount in value, at most 2 % of the buyer's estimate (art. 24); returned within 48 h to rejected bidders.
- Arrêté n° 1692-23 (23 June 2023) on electronic procedures; electronic guarantees since 2023 / 2024.
- No newer CCAG-T than the 2016 one was found. The 2016 text still cites the old decree by number: how its cross-references read under the 2023 decree is a lawyer's point.
- Décret 2-16-344 was amended by décret 2-19-184 (2019): the amendment was not read.

**Not verified at all:** the exact list of papers per envelope under the 2023 decree; supplies / services rules (CCAG-EMO and what applies to supplies); the price-revision rules and formulas; the advance payment decree 2-14-272; withholding of VAT at source on public payments; the portal's terms of use and whether it offers an export or alerts; approval and offer-validity periods.

**Consequence for the design:** every rate, cap, period and formula is a **value on the contract, pre-filled from a named default set, typed from the CPS and ticked by the Checker**. The default set "Travaux — CCAG-T 2016" ships with the values above. Sets for supplies and services ship **empty** (the form refuses to go on until they are filled). No figure lives in code.

### 6.2 Decisions

- **Two halves, two records:** `tender` (the bid) and `public_contract` (the won marché). A contract can also be created alone (a marché already running at go-live, a bon de commande).
- **The buyer is a customer** (`customers` + a flag and a type). Invoices need a customer with checked legal details anyway.
- **The price schedule does not reuse quote rows; it reuses the quote engine.** A bid is not a document we number and send (quotes get a gap-free DV number at sending), lost bids must not pollute sales figures, and a bordereau line needs a price number, a lot and sections. So: own lines table, **same server functions** for line amounts, VAT rates and rounding, and the same cost estimate (`app.estimate_product_cost`) for the owner's cost column. At the win the lines are frozen as the contract's price schedule, and the project budget is frozen from the bid's cost lines (existing budget mechanism).
- **A décompte is cumulative** (works to date minus the previous décompte = this instalment), as the buyer's own paper is. Two columns everywhere: **ours** and **the buyer's approved figure**. The buyer's is the authority; gaps are shown line by line (design §6.12).
- **Invoice = the period's works (HT + VAT), made by the existing invoice engine** from an approved décompte. What the buyer keeps back (retenue, penalties, advance repayment, withholding) is recorded as **amounts held on that invoice**, each with its own expected release, so the "who owes us" list shows "retenue de garantie, not due yet" apart from late money. The accounting treatment of penalties and retenue is the accountant's to confirm **[Verify]**.
- **Interest is shown, never booked:** "the State is 47 days late, about X DH of interest to claim", computed by the formula above from a dated rate table typed in by us each quarter. No rate for the quarter -> no amount, a notice instead.
- **Guarantees are commitments, not payments.** They are tracked with amounts, bank, dates and reminders. Bank fees are entered as normal expenses on the project.
- **Deadlines are computed on the server** from the orders of service (stop / restart / extension) by one function with hand-checked cases. Reminders are chatter activities created by the system (they show in the clock everywhere) plus one calendar.
- **Veille without scraping.** v1: "Nouvel appel d'offres" with the portal link pasted (host allow-list `marchespublics.gov.ma`), the downloaded files dropped into the tender's Drive folder, buttons that open the portal's own search in a new tab. Automatic import comes only if the portal allows it in writing or offers an export. Reading forwarded alert e-mails would need a mail service (a cost): not now.
- **AI reading of the tender file** (deadlines, papers asked, caution, lots, price lines) is slice MP5: it needs the server AI module of the inbox (S1) and its own measured test on real tender files (spend: Ali's OK). Until then the price lines are pasted or imported from CSV by a literate person.
- **The actual filing stays on the national portal** with the company's certificate. Mosaid prepares, checks and records.

### 6.3 Data model

**`0067_tenders`**
- `customers`: `is_public_buyer`, `buyer_type` (`etat` | `collectivite` | `etablissement_public` | `autre`).
- `tenders` (id, company, reference, buyer customer null + buyer name text, object, nature `travaux` | `fournitures` | `services`, procedure, portal url, buyer's estimate, submission deadline (date + hour), opening date, site visit, questions deadline, offer validity days, place, stage `repere` | `etude` | `preparation` | `depose` | `gagne` | `perdu` | `annule`, go / no-go + by whom, responsible user, opportunity null, project null, result: winner name, winning amount, our rank, lost reason, bid revision, submitted at / by, portal receipt document).
- `tender_lots` (tender, no., object, estimate, caution provisoire amount, we bid yes / no, result).
- `tender_requirements` (tender, lot null, envelope `administratif` | `technique` | `additif` | `offre_technique` | `offre_financiere`, label, asked from `tous` | `attributaire`, vault doc type null, drive document null, status `manquant` | `pret` | `expire` | `sans_objet`, position).
- `tender_requirement_templates` (per nature): seeded with the usual papers, **marked "to check against the decree"**, editable by the company.
- `tender_price_lines` (tender, lot, position, kind `section` | `prix`, price no., designation, unit text, quantity, our unit price, VAT rate, HT / VAT / TTC computed, product / item null, estimated cost centimes — not granted, `costs.view` only).
- `guarantees` (id, company, tender null, contract null, kind `provisoire` | `definitive` | `retenue` | `avance` | `autre`, form `caution_bancaire` | `depot` | `retenue_sur_acomptes`, bank, reference, amount, issued on, expected release on (computed by rule), release asked on, released on, status `a_constituer` | `active` | `a_liberer` | `mainlevee_demandee` | `liberee` | `saisie`, document).
- Vault: `doc_type` values on Drive documents (attestation fiscale, attestation CNSS, registre de commerce, statuts, pouvoirs, références…) with `expires_on`; a requirement is "prêt" only if its paper is valid **on the submission day**.
- `text_checks`: new subjects `tender_bid`, `contract_terms`, `guarantee`, `decompte_approved`.
- Permissions: `tenders.view`, `tenders.manage`, `tenders.submit` (PIN).

**`0068_public_contracts`**
- `public_contracts` (id, company, tender / lot null, buyer customer, number, object, nature, project, initial amount HT / VAT / TTC frozen, approval notified on, execution period, status `notifie` | `en_cours` | `ajourne` | `recu_provisoire` | `recu_definitif` | `solde` | `resilie`; **terms**: default set used, caution définitive bp + days to set up, retenue bp per instalment + cap bp + replaced by caution yes / no, penalty per-mille per day + cap bp, payment days, guarantee months, revisable yes / no + formula text, advance terms, VAT rates, covered by the payment-delay decree yes / no; terms revision + check status).
- `contract_price_lines` (frozen copy of the bid lines; lines added by an avenant carry its id).
- `service_orders` (contract, no., kind `approbation` | `commencement` | `arret` | `reprise` | `prolongation` | `travaux_supplementaires` | `augmentation_masse` | `autre`, notified on, effective on, days, document).
- `contract_amendments` (avenants: no., reason, amount change, days change, status `projet` | `signe` | `approuve`, document).
- `contract_receptions` (kind `provisoire` | `definitive`, date, reservations + deadline + lifted on, document).
- Functions: `app.contract_deadline(contract)`, `app.contract_current_amount(contract)`, `app.guarantee_due_dates(contract)`.
- Permissions: `contracts.view`, `contracts.manage`, `contracts.post` (PIN).

**`0069_decomptes_and_payment_tracking`**
- `attachements` (contract, no., period, status `brouillon` | `remis` | `accepte`, filed on, signed on, document) + lines (price line, quantity this period, kind `termine` | `non_termine` | `approvisionnement`).
- `decomptes` (contract, no., kind `provisoire` | `dernier_provisoire` | `definitif`, attachement, status `brouillon` | `propose` | `approuve` | `facture` | `paye`, our totals, buyer's totals, buyer's document, invoice id).
- `decompte_adjustments` (décompte, code `retenue_garantie` | `penalite` | `avance_remboursement` | `revision_prix` | `retenue_source` | `autre`, label, sign, basis `rule` | `manual`, our amount, buyer's amount).
- `invoice_holdbacks` (invoice, kind, amount, expected release on, released by payment null).
- `payment_clocks` (per décompte / invoice: filed on, service-fait date, due date, suspensions from / to, paid on) and `moratory_rates` (quarter, rate, source note; written by the admin CLI only).
- Functions: `app.decompte_compute(id)` (cumulative, retenue cap, penalty cap), `app.payment_delay(id)` (days late, interest estimate), `app.create_invoice_from_decompte(id)` (step-up, idempotent wrapper as `0047`).
- Aging views learn about holdbacks (existing aging tests must stay green with no holdback).

### 6.4 Ops

`tenders.list | aggregate | calendar | get | create | update | set_stage | decide_go | request_check | mark_submitted | mark_won | mark_lost | cancel`, `tender_lots.save`, `tender_requirements.list | save | attach | apply_template`, `tender_lines.list | save | import | price_from_estimate`, `tenders.pdf` (bordereau des prix), `guarantees.list | get | save | request_release | mark_released | mark_called`, `contracts.list | aggregate | get | create_from_tender | create | update_terms | request_terms_check`, `service_orders.save`, `amendments.save | approve`, `receptions.save`, `attachements.list | get | save | file | accept`, `decomptes.list | get | create | propose | record_approved | create_invoice | reconcile`, `public_payments.list` (days waiting, interest estimate), `marches.deadlines` (one calendar feed: kinds as an enum), `vault.expiring`.

### 6.5 Who confirms what

| Step | Machine check (blocks) | Checker (literate, text) | Owner / PIN |
|---|---|---|---|
| Tender header | deadline in the future; amounts ≥ 0 | reference, object, deadline day **and hour**, caution amount, estimate against the notice | — |
| Papers checklist | every "tous" paper present and valid on the submission day | the list itself against the règlement de consultation | — |
| Price schedule | every line priced; lines sum to the total; VAT sums | each line (designation, unit, quantity) side by side with the CPS page | margin and go / no-go (owner only sees cost) |
| Mark as filed | all of the above green; caution provisoire recorded when asked | approval of the current bid revision | `tenders.submit` + PIN |
| Contract terms | all rates filled; caps ≥ rates | every rate and period against the CPS | — |
| Guarantee | amount = rule on the contract (or a typed reason) | amount, bank, reference against the bank's paper | — |
| Décompte (ours) | cumulative ≥ previous; retenue and penalty caps | — | — |
| Décompte (buyer's) | totals arithmetic | figures against the scanned décompte | — |
| Invoice from décompte | invoice = period works; customer checked; invoicing live | first invoice per customer (existing rule) | `sales.post` + PIN (existing) |
| Avenant, reception | dates in order | text and amounts against the signed paper | — |

The Checker never sees cost or margin columns.

### 6.6 Screens (all "M-", built on the existing engines; no new view type)

| Id | Screen | Notes |
|---|---|---|
| M-MP-00 | Menus: Appels d'offres · Marchés · Cautions · Décomptes · Paiements · Échéances · Analyse · Configuration | |
| M-MP-01 | Tenders kanban by stage (drag) | card: buyer, object, estimate in big digits, countdown chip green / orange / red, papers ring "7 / 9", caution amount, activity clock; pattern of CR-01 |
| M-MP-02 | Tenders list | |
| M-MP-03 | **Échéances** calendar | filing deadlines, site visits, caution to set up (D+20), start orders, planned ends, monthly attachement, payment due dates, guarantee releases, end of guarantee period, papers expiring |
| M-MP-10 | Tender form | statusbar = stages; buttons Go / No-go · Demander la vérification · Marquer déposé · Gagné · Perdu; smart buttons Documents · Pièces · Caution · Marché; tabs Résumé · Lots · Dossier · Bordereau des prix · Résultat; chatter |
| M-MP-11 | Lost dialog (winner, winning price, reason) | pattern of the CRM lost dialog |
| M-MP-12 | Check view: tender PDF left, lines right | same split layout as the inbox item form |
| M-MP-20 | Contracts list + kanban by status | |
| M-MP-21 | Contract form | statusbar Notifié › En cours › Réception provisoire › Réception définitive › Soldé; smart buttons Projet · Décomptes · Factures · Cautions · Documents · Reste à encaisser; tabs Conditions · Bordereau (planned / done / %) · Ordres de service · Attachements · Décomptes · Avenants · Cautions · Pénalités et révision · Réceptions · Paiements |
| M-MP-30 | Attachement form (lines from the schedule, quantity this period, cumulative) | |
| M-MP-31 | Décompte form: ours vs buyer's, gap rows marked | |
| M-MP-40 | Guarantees list, kanban by status, form | total tied up at banks on top |
| M-MP-50 | Payments: per décompte, days waiting as a growing counter, interest estimate | |
| M-MP-60 | Analyse: win rate, our price vs winning price per buyer (pivot / graph) | |
| M-MP-90 | Configuration: paper templates, default term sets, interest rates (read-only), Pièces de la société (-> Drive M-DO-31) | |

Drive: each tender gets a folder `Marchés publics / <year> / <reference>` with fixed sub-folders (1 Dossier d'appel d'offres · 2 Soumission · 3 Marché notifié · 4 Ordres de service · 5 Attachements et décomptes · 6 Cautions · 7 Avenants · 8 Réceptions · 9 Courriers), readable by roles holding `tenders.view`.

### 6.7 Links to the other apps

- **Ventes / Comptabilité:** buyer = customer; décompte -> invoice (existing numbering, PDF, Checker rule) -> payment (existing ops); holdbacks show in receivables; guarantees and "owed by the State" feed the owner tile later (L3).
- **Projets:** a won tender creates the project, freezes the budget from the bid's cost lines, and the contract's works become tasks; site labour comes from timesheets; the Bilan tab shows planned vs real for the marché.
- **CRM:** an opportunity with source "tender" can open a tender; the tender board reuses the pipeline components.
- **Drive:** company papers with expiry, one folder per tender, every signed paper linked to its record.
- **Inbox:** an ordre de service or a bank caution sent by WhatsApp lands in the inbox and is linked to the contract by hand (class "Autres" in v1).

### 6.8 Tests

- Hand-checked calculation cases, written first, from the texts: retenue over six instalments reaching the 7 % cap (with an avenant moving the cap); penalty days × 1/1000 hitting 8 %; deadline with one stop / restart and one extension; payment clock with the 30-day "deemed service fait" and a suspension; interest over a quarter change; warning at 20 days before the initial amount is reached.
- **One real contract's décomptes reconciled to the buyer's figures to the centime** (design §9, phase 3 "done when"). Needs a real file from a pilot company; kept outside git.
- DB: rights per role; cost column never readable without `costs.view`; Checker subjects and revisions (an edited line re-opens the check); `mark_submitted` refused while anything is red; frozen price schedule immutable; guarantee state machine; holdback and aging matrix; idempotent invoice-from-décompte (replay, replay with other content); company wall on every table.
- API: every op, every template role; calendar feed ids = the records' own dates.
- Web: e2e win path (create -> checklist -> lines -> check -> filed -> won -> contract) and run path (start order -> attachement -> décompte -> buyer's figures -> invoice with PIN -> payment -> final acceptance -> guarantees to release); our own baselines for every M- screen at both sizes.

### 6.9 Slices

| Slice | What | Review | Size |
|---|---|---|---|
| MP0 | No code. Ali picks the first nature (works or supplies); two real tender files and one finished contract with its décomptes are collected; the Checker / lawyer confirms the default set and the papers list | gate | — |
| MP1 | `0067` + tender, lots, requirements, lines, guarantees (provisoire), vault types, checks | **REVIEW STOP** (rights, owner-only costs, Checker gate) | L |
| MP2 | Web: M-MP-00 … 12, 40, calendar | QA by a different agent | L |
| MP3a | `0068` + contracts, terms, orders of service, deadline function, avenants, receptions, guarantees (all kinds) | **REVIEW STOP** | M |
| MP3b | `0069` + attachements, décomptes, adjustments, invoice from décompte, holdbacks, payment clocks, interest | **REVIEW STOP (money)** + reconciliation test on the real contract | L |
| MP4 | Web: M-MP-20 … 31, 50, 60, 90 | QA by a different agent | L |
| MP5 | AI reading of the tender file into a proposal (never auto-accepted), after its own measured test | spend = Ali; REVIEW STOP on the AI path | M |

**Size of the app: XL** (about Ventes and Comptabilité together).

---

## 7. New overall build order

Two lanes run side by side as today: **web** (`web/`) and **API** (`api/` + `contract/` + `db/`); never two agents in one folder. The API lane is ahead (most Block 3 ops exist), so it takes the new apps' server halves while the web lane copies screens.

| # | Web lane | API lane (in parallel) | Why here |
|---|---|---|---|
| 1 | **Lock + trial screens** (in flight) | 0059 merged, **0060 trial** (REVIEW STOP), then 0061 set-up | Already specified and half built. The trial is an access rule on every op: land it before more ops are added so its "every op" test covers them. |
| 2 | **Ventes rest: V5 À facturer -> V9 PDF / aperçu -> V7 Analyse -> V8 Configuration**; Block 2 sign-off | **S0** document-reading test (tools only, Ali's spend OK); **D1 Drive** (0062, 0063) | V5 is the money path (deliver, invoice); V9 is what the customer receives; V7 / V8 add little and go last. Drive's server half has no dependency, so it starts now. |
| 3 | **Comptabilité** (invoices, payments, bills) | D1 review fixes; **S1 inbox** pipeline (0064) | Getting paid closes the sell loop. The inbox needs the payment form and the bill form. |
| 4 | **Achats** | **PJ1 Projets** (0065) | Buying feeds stock and costs; bills are the inbox's first target. |
| 5 | **Drive web (D2) + attachments (D3)** | **CR1 CRM** (0066) | Every later app files papers; bills get their PDF beside them. |
| 6 | **Inbox S2** (upload path, no WhatsApp yet) | MP1 tenders (0067) starts once MP0 is answered | The "nobody types" promise for invoices and delivery slips; needs Achats, Comptabilité, Drive. |
| 7 | **Inventaire -> Fabrication** | MP1 review; MP3a (0068) | Stock and production memory = the workshop's core (design §1). |
| 8 | **Projets (PJ2, PJ3)** | MP3b (0069) | The pain Ali named first: nobody knows what a job really cost. Needs Fabrication (runs) and Employés data (already in the API). Builds the kanban drag. |
| 9 | **Contacts -> Employés -> Paramètres** (users, roles, devices: J06) | review fixes; deploy preparation | Needed to run a pilot without us at the keyboard. |
| 10 | **Block 4, pilot set: L5 Checker list -> L2 face login -> L4 shop floor (with tasks) -> L3 owner home -> L1 picture layer** | dashboard read ops; L6 material proposals reuse the S1 AI module | The owner and the workers do not read: without these the workshop pilot cannot start, whatever else exists. L5 first because Marchés leans on the Checker. |
| — | **Deploy P3** (Ali: server, DNS) -> **workshop pilot can start** | **S3 WhatsApp** (0070) as soon as Meta's set-up is done; S4 voice after its test | The webhook needs a public address. |
| 11 | **CRM (CR2)** | — | Cheap now (drag, lost dialog, stages exist from Projets). Low value for a workshop with known customers; the reference account's own CRM is empty. |
| 12 | **Marchés publics: MP2 (win) -> MP4 (run)** | MP5 AI reading | Biggest app; needs Drive, Projets, invoicing, payments, the Checker list and real files. It is the design's phase 3, placed after the first pilot on purpose. |
| 13 | Phones P1 / P2; remaining catalogue apps | — | As Plan 4b. |

**What moved against the earlier plans:** the inbox (was "Block 4 L7") moves up to step 6, right after Drive; Projets enters Block 3 between Fabrication and Contacts; CRM and Marchés come after the pilot set, not before. If Ali wants Marchés sooner (a tender company as first pilot instead of a workshop), steps 10 and 12 swap, and L5 moves in front of MP2: it costs the workshop pilot roughly the length of Marchés.

## 8. Risks

1. **Scope.** Four apps add roughly one more "Block 3". Marchés alone is XL. The pilot date moves unless the order above is kept (pilot set before CRM and Marchés).
2. **Legal figures.** Only works contracts and the payment-delay decree were read in the official text. A wrong default on a bid or a décompte is the design's named failure. Brake: values per contract, Checker tick, empty defaults for unverified natures, reconciliation to a real décompte before sign-off.
3. **The 2016 CCAG-T under the 2023 decree.** Its cross-references point at the old decree. A lawyer or a practising tender officer must confirm nothing in it was overridden.
4. **Master key of the Drive.** Lost key = lost files; leaked key + stolen disk = readable files. Needs a written key procedure before real documents go in.
5. **One disk.** Until the second-place backup exists, the Drive must not be sold as "safe".
6. **Folder rights are a new access rule** on top of roles. Two rules that both must pass are easy to reason about but must be tested as a matrix; this is the D1 review stop.
7. **Holdbacks change the receivables picture.** A mistake shows wrong "who owes us" totals. Brake: existing aging suite unchanged with no holdback; review stop.
8. **Timesheets + step taps can double-count labour.** Flagged, not blocked; watch in the pilot.
9. **Catalogue gaps** (task board of one project, CRM lost dialog and quick add, Documents inspector and upload). These need the trial account sign-in that is still waiting; without them those screens are built on provisional values.
10. **No scraping** means tender entry is by hand until AI reading (MP5) works; that is slower than the companies selling tender alerts.
11. **Kanban drag ordering under concurrency** (two people moving cards): positions must be server-assigned; PG16 test in PJ1.

## 9. Costs

- **Build:** zero in services. `@dnd-kit/core` (free, MIT) is the only new library; encryption uses Node itself.
- **Monthly, when deployed:** disk space for the Drive (size of the server plan); a second place for backups; optional ClamAV = a server with more memory. No figure is quoted: read the provider's price list at order time.
- **AI:** MP5 test run and then a cost per tender file read (figure comes from the test, as for the inbox).
- **People:** lawyer time (already approved for CNDP) widened to the points below; the accountant for two questions.

## 10. For Ali

**Decide**
1. The order in §7: workshop pilot first, Marchés after (recommended), or Marchés first?
2. Marchés: which nature first — **works** (rules verified) or supplies?
3. Which company lends real files: two tender files and one finished contract with all its décomptes?
4. Drive storage: server disk now (recommended)? Where does the second copy go?
5. Drive quota per plan (proposal: trial 1 GB; paid plans with your price list) and file size limit 25 MB?
6. Virus scanner: none in v1 with the strict file-type list (recommended), or ClamAV and a bigger server?
7. Who keeps the Drive master key, and where are the two sealed copies?
8. File types: is the list enough (pdf, images, Word, Excel, csv, txt)? Plans (dwg) and zip are refused in v1.
9. CRM: do reps see only their own cards (recommended) or everyone's?
10. Timesheets: hours typed by the office now, shop-floor taps later — agreed?
11. OK to install `@dnd-kit/core` when the Projets board is built?

**Legal / expert checks (lawyer, accountant, or a tender officer)**
- Décret 2-22-431: text in hand; list of papers per envelope; caution provisoire rule (art. 24); what replaced the old articles the CCAG-T cites.
- Supplies and services: which general conditions apply, with their caution, retenue, penalty and guarantee figures.
- Price revision and advance payment rules.
- Accountant: how retenue de garantie, penalties and withholding at source are booked; how long business papers must be kept; "DH" on décompte invoices.
- marchespublics.gov.ma: terms of use; is there an export, an alert service, or an official data feed? (A letter to the portal's operator is the clean way.)
- CNDP: tender files and bank guarantees stored in the Drive; ciphertext backups outside Morocco, if wanted.

**Provide when the slice comes**
- Sign-in on the trial reference account (still waiting) so the missing screens can be captured.
- OK for the tender-reading test spend (MP5) and for the inbox test (S0).

## Sources (checked 2026-11-18)

Primary texts read:
- CCAG-T, décret n° 2-14-394 of 13 May 2016, Bulletin officiel n° 6470 (copy hosted by ONEE): https://www.one.org.ma/FR/doc/dam/Textes/CCAGT%202016.pdf
- Décret n° 2-16-344 of 22 July 2016, payment deadlines and late-payment interest (Ministry of Justice, Adala portal): https://adala.justice.gov.ma/api/uploads/2025/11/26/Décret%20n°2-16-344%20fixant%20les%20délais%20de%20paiement%20et%20les%20intérêts%20moratoires%20relatifs%20aux%20commandes%20publiques.docx-1764149518445.pdf

Secondary (not the official text):
- Décret 2-22-431 in force 1 September 2023: https://medias24.com/2023/03/24/marches-publics-le-nouveau-decret-entrera-en-vigueur-en-septembre-2023/ · https://www.labase-lextenso.fr/l-essentiel-droits-africains-des-affaires/2023-n6/maroc-un-nouveau-decret-relatif-aux-marches-publics-DAA201q5 · https://dwfgroup.com/fr-fr/news-and-insights/insights/2023/5/reforme-des-marches-publics-au-maroc
- Official French PDF of the decree (could not be opened today, host not reachable): https://newweb.ofppt.ma/sites/default/files/Decret_marches_publics_n_2_22_431_du_09_03_2023_Fr.pdf
- Cautions under the 2023 decree and arrêté 1692-23 (specialist blog): https://splitglass.com/blog/cautions-garanties-marches-publics-maroc
- Ministry of Finance list of texts (mentions décret 2-19-184 amending 2-16-344): https://www.finances.gov.ma/fr/Pages/textes-juridiques.aspx
- CCAG-T 2016 presentation: https://www.fnh.ma/article/actualite-economique/marches-publics-en-beton-ce-nouveau-texte

Not verified, builder or expert must check: every item under "Not verified at all" in §6.1; whether `projects` already has `customer_id`; that `SET TRANSACTION READ ONLY` (trial) does not block the download log line written outside `runOp`; streaming upload with Fastify 5 raw bodies above the present 5 MB limit; AES-256-GCM streaming limits in Node 24 for 25 MB files; object storage offers of Moroccan hosts.

## Ali's decisions (2026-11-18)

1. **Pilot covers both** workshops and Marchés publics: Marchés moves before the pilot start (Fable to re-order; pilot date moves later).
2. **Real tender files:** Ali provides 2 tender files + 1 finished contract with its décomptes in `C:\dev\erp-data\a-deposer\6-marches-publics\` (outside git).
3. **Drive storage:** files on the server disk, encrypted; one nightly backup copy to a storage box at a different provider (Ali picks and pays when the server is chosen); master key held by the server to work, plus two copies kept only by Ali (password manager + printed paper in a safe place).
4. **`@dnd-kit/core`:** OK to install when drag-and-drop is built.

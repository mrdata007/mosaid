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
| Migrations | `0059_order_lock` + `0060_plan_and_trial` merged into the web branch (5854ca5); `0061` = V6 item photo placeholder + sale price (V6 API ruling, end of this file); `0062` reserved for the first-run set-up (lock / trial verdict, T2) | `db/migrations/` |

Design doc links: §6.11 (project history), §6.12 (tender CRM, win and run), §0 (Checker approves bids), §7.1 (owner-only costs and margins), §9 (tenders = own phase, gate: rules from the decree / CCAG and tender type chosen).

## 2. Decisions that hold for all four apps

- **Same rules as Plan 4b:** screens are view definitions on the existing engines; writes only through registry ops; fixed SQL with enum filters (`ListQuery`); French strings through the catalogue; gates 1-3 on copied screens; Mosaid-only screens ("M-" ids) have no gate against a reference, only our own baselines (gate 3) and the QA checklist.
- **Owner-only numbers stay owner-only** (costs, margins, profit, stock value, hourly cost): `costs.view`. The office and the Checker see sale prices, not costs.
- **Money and stock writes keep PIN + Checker.** New money paths in this plan: invoice from a décompte, amounts held back on an invoice. Both are REVIEW STOPs.
- **One new shared component: kanban drag.** `@dnd-kit/core` (already in Plan 4b's stack line, MIT, not installed yet) + one op per board (`*.set_stage`). Built once in the Projets slice, reused by CRM and the tender pipeline.
- **Chatter everywhere:** the new records join `app.chatter_record_type`. A new enum value cannot be used in the transaction that adds it (same reason as `0018_enum_values`), so all values are added in one small migration first.
- **Company data out of git:** fixtures use invented names; tender files, bank guarantees and décomptes used for tests stay in `C:\dev\erp-data\…`, never in the repo.

### Migration numbers

`0059` lock and `0060` trial are taken. `0061` = `item_placeholder_and_sale_price` (V6 API ruling, end of this file). `0062` is reserved (first-run set-up). Renumbered 2026-11-18, twice: the V6 ruling moved every number below up by one; the notice import (§6.10) took `0069` and moved the three after it up by one more. The WhatsApp plan's `0059_inbox` / `0060_wa` are `0065` / `0072` (that plan is updated too).

| No. | File | Slice | Review |
|---|---|---|---|
| 0063 | `new_apps_enum_values` (chatter types: `drive_document`, `project_task`, `opportunity`, `tender`, `public_contract`, `guarantee`, `decompte`, `inbox_item`) | D1 | normal |
| 0064 | `drive` | D1 | **REVIEW STOP** |
| 0065 | `inbox` (was WhatsApp 0059) | S1 | **REVIEW STOP** |
| 0066 | `project_tasks_and_timesheets` | PJ1 | **REVIEW STOP** (changes a cost figure) |
| 0067 | `crm` | CR1 | normal |
| 0068 | `tenders` | MP1 | **REVIEW STOP** |
| 0069 | `tender_notices` (shared notice table, import runs, importer login) | MI1 | **REVIEW STOP** (outside fetch, table shared by all companies) |
| 0070 | `public_contracts` | MP3a | **REVIEW STOP** |
| 0071 | `decomptes_and_payment_tracking` | MP3b | **REVIEW STOP** (money) |
| 0072 | `wa` (was WhatsApp 0060) | S3 | **REVIEW STOP** |
| 0073 | `marches_ai` (company tender profile, notice scores, file readings; Ali's decision 6, see §7) | A10 | **REVIEW STOP** (AI path) |
| 0074–0077 | **built** (not reserved): `document_open_and_money_once`, `bill_without_file`, `money_a3b`, `invoice_policy` | A3 | done |
| 0078 | `construction_enum_values` (chatter types `site_log`, `attendance_sheet`, `site_request`, `equipment`, `maintenance_request`; location kind `site`) | C1 | normal |
| 0079 | `chantiers` | C1 | **REVIEW STOP** |
| 0080 | `site_attendance` | C2a | **REVIEW STOP** (personal data, wages) |
| 0081 | `site_logs` | C3 | normal + security read |
| 0082 | `equipment` | C4 | normal |
| 0083 | `btp_estimates` | C5 | **REVIEW STOP** |
| 0084 | `private_contract_extras` | C6 | **REVIEW STOP** (money) |
| 0085 | `subcontracts` | C7 | **REVIEW STOP** (money) |
| 0086 | `construction_cost_bridges` | C8 | **REVIEW STOP** (cost figure) |
| 0087 | `wholesale_enum_values` (chatter types `price_list`, `delivery_return`, `delivery_round`, `bank_deposit`) | G1 | normal |
| 0088 | `item_barcodes_and_packaging` | G1 | normal |
| 0089 | `price_lists` (lists, rules, customer prices, list price + discount on quote / order lines) | G2 | **REVIEW STOP** |
| 0090 | `customer_credit` | G3 | **REVIEW STOP** (money) |
| 0091 | `sales_reps` | G4 | **REVIEW STOP** (row rule) |
| 0092 | `instrument_portfolio` | G5 | **REVIEW STOP** (money) |
| 0093 | `delivery_returns` | G6 | **REVIEW STOP** (stock + invoiceable quantity) |
| 0094 | `delivery_rounds` | G7 | **REVIEW STOP** |
| 0095 | `batch_expiry_and_trace` | G8 | normal |
| 0096 | `commissions` | G9 | normal |

*Added 2026-11-18 (construction layer, `2026-11-18-plan-construction.md` §4; proposed, waiting for Ali):* `0078`–`0086` are reserved for it. Built today: up to `0061`, `0063`, `0064`, `0074`–`0077`. That plan also asks for three changes inside migrations reserved here and **not built yet**, with no new number: `0068` gains `company_qualifications`; `0070` names its table `contracts` with `client_kind` (`public` | `private`) and `direction` (`sale` only until `0085`), private term set empty; `0071` keeps the State payment clock for public contracts only. `0066` keeps `timesheet_lines.source` as a checked text and `0065` keeps the inbox class list extensible.

*Added 2026-11-18 (wholesale layer, `2026-11-18-plan-wholesale.md` §4; proposed, waiting for Ali):* `0087`–`0096` are reserved for it. **Next free: `0097`.** One number will move: `0083_btp_estimates` restates the quote line functions that `0089` touches and will be cut after it, so by the rule below it takes the next free number at its cut. The construction changes inside `0070` / `0071` (public and private) are now decided by Ali, not proposed.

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

### Data model — `0064_drive`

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

**Slices:** D1 API + DB (0063, 0064) — **REVIEW STOP** (files, keys, rights). D2 web. D3 attachments on every chatter form (W12b). **Size: L** (D1 M, D2 M, D3 S).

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

### Data model — `0066_project_tasks_and_timesheets`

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

### Data model — `0067_crm`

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
- **Veille without scraping.** v1: "Nouvel appel d'offres" with the portal link pasted (host allow-list `marchespublics.gov.ma`), the downloaded files dropped into the tender's Drive folder, buttons that open the portal's own search in a new tab. **Changed by Ali, 2026-11-18: notices are imported automatically from the official portal only, see §6.10; the pasted link stays as the fallback.** Reading forwarded alert e-mails would need a mail service (a cost): not now.
- **AI reading of the tender file** (deadlines, papers asked, caution, lots, price lines) is slice MP5: it needs the server AI module of the inbox (S1) and its own measured test on real tender files (spend: Ali's OK). Until then the price lines are pasted or imported from CSV by a literate person.
- **The actual filing stays on the national portal** with the company's certificate. Mosaid prepares, checks and records.

### 6.3 Data model

**`0068_tenders`**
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

**`0070_public_contracts`**
- `public_contracts` (id, company, tender / lot null, buyer customer, number, object, nature, project, initial amount HT / VAT / TTC frozen, approval notified on, execution period, status `notifie` | `en_cours` | `ajourne` | `recu_provisoire` | `recu_definitif` | `solde` | `resilie`; **terms**: default set used, caution définitive bp + days to set up, retenue bp per instalment + cap bp + replaced by caution yes / no, penalty per-mille per day + cap bp, payment days, guarantee months, revisable yes / no + formula text, advance terms, VAT rates, covered by the payment-delay decree yes / no; terms revision + check status).
- `contract_price_lines` (frozen copy of the bid lines; lines added by an avenant carry its id).
- `service_orders` (contract, no., kind `approbation` | `commencement` | `arret` | `reprise` | `prolongation` | `travaux_supplementaires` | `augmentation_masse` | `autre`, notified on, effective on, days, document).
- `contract_amendments` (avenants: no., reason, amount change, days change, status `projet` | `signe` | `approuve`, document).
- `contract_receptions` (kind `provisoire` | `definitive`, date, reservations + deadline + lifted on, document).
- Functions: `app.contract_deadline(contract)`, `app.contract_current_amount(contract)`, `app.guarantee_due_dates(contract)`.
- Permissions: `contracts.view`, `contracts.manage`, `contracts.post` (PIN).

**`0071_decomptes_and_payment_tracking`**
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
| MP1 | `0068` + tender, lots, requirements, lines, guarantees (provisoire), vault types, checks | **REVIEW STOP** (rights, owner-only costs, Checker gate) | L |
| MP2 | Web: M-MP-00 … 12, 40, calendar | QA by a different agent | L |
| MI0 | No app code. Probe from the future server: robots.txt, one list page, one notice page, with our real user agent; write down what the portal answers and how the pages are built (§6.10) | gate: refused or form-only -> stop, keep the pasted link | S |
| MI1 | `0069` + importer CLI (nightly), parser, notice ops, `tenders.create_from_notice` | **REVIEW STOP** (outside fetch, untrusted HTML, shared table) | M |
| MI2 | Web: M-MP-05 Avis publiés, M-MP-06 notice sheet, J-n chip everywhere | QA by a different agent | S |
| MP3a | `0070` + contracts, terms, orders of service, deadline function, avenants, receptions, guarantees (all kinds) | **REVIEW STOP** | M |
| MP3b | `0071` + attachements, décomptes, adjustments, invoice from décompte, holdbacks, payment clocks, interest | **REVIEW STOP (money)** + reconciliation test on the real contract | L |
| MP4 | Web: M-MP-20 … 31, 50, 60, 90 | QA by a different agent | L |
| MP5 | AI reading of the tender file into a proposal (never auto-accepted), after its own measured test | spend = Ali; REVIEW STOP on the AI path | M |

### 6.10 Automatic import of public notices (slices MI0-MI2) — Ali, 2026-11-18

**Decision (Ali): "les marchés publics is public for everyone".** Mosaid imports tender notices by itself from the official portal **marchespublics.gov.ma only**. Never from j360.info or maroc-business.com (their terms forbid it, `replica/marches-inspiration.md` §5). No permission request to the TGR. This replaces the "only with written permission" line of that file's §5.

**Checked today:** `https://www.marchespublics.gov.ma/robots.txt` answered **403** to a plain automated request (no browser, foreign address). So robots.txt is **not read yet**, and the portal may refuse non-browser clients. Hence MI0 before any code.

**Rules of the importer (fixed)**
- **One host:** `www.marchespublics.gov.ma`, https, hard-coded. A redirect to another host is not followed. No user can make the server fetch a link (the pasted link is stored, never fetched on demand).
- **robots.txt first, every night.** A path it disallows is not fetched. robots.txt unreadable -> no run that night.
- **Honest user agent, no personal data:** `MosaidBot/1.0 (+<public page that says who we are and how to reach us>)`. Never a fake browser, no captcha solving, no changing addresses to get round a refusal. A 403 / 429 / captcha page = stop for the night and raise the alert; three nights in a row = stop until a person looks.
- **Slow:** one request at a time, at least 10 s between two, at most 300 requests a night, between 01:00 and 05:00 Morocco time. Numbers live in config; MI0 may lower them, never raise them without Ali.
- **Each notice once:** the list pages give the new notices; one page read per new notice; the result is cached and never asked again. (Question 13 in §10: one re-read for followed notices, to catch a postponed deadline.)
- **Public notice fields + the official link only.** No DCE / CPS file is downloaded: the user downloads the file himself on the portal and drops it in the tender's Drive folder, as in v1. No person's name, phone or e-mail is stored. No login to the portal, no certificate, no e-caution module.
- **A page we cannot read is an alert, not a crash and not a guess.** A field we cannot read stays empty and shows "à vérifier sur le portail"; an amount or a date is kept only if it parses strictly (fr format, Africa/Casablanca). More than 20 % unreadable notices in one run = "the portal changed": the run stops and nothing half-read is published.
- **The portal stays the authority.** Every card and sheet has "Ouvrir sur le portail" and the date we read it. Imported text is shown as plain text, never as HTML.
- **The pasted link stays** ("Nouvel appel d'offres" of v1) for a notice we missed or when the import is stopped. A pasted link that matches a cached notice fills the form from the cache.

**Fields per notice** (list of `replica/marches-inspiration.md` §4.2): procedure type (AOO / AOR / concours / consultation / bon de commande), n° AO (référence), objet, acheteur public, lieu d'exécution, date limite de remise des plis **with the hour**, estimation TTC, **caution provisoire**, **qualification / classification asked** (secteur, qualification, classe, as written), visite des lieux (date), séance d'ouverture des plis (date + hour), official link. The list page shows the first seven (seen 2026-11-18); where the other four are is for MI0 to find. **If they are only inside the DCE file, they stay empty until the user or MP5 reads the file** (we do not download it).

**Data model — `0069_tender_notices` (REVIEW STOP)**
- `tender_notices`: **no company column, one row per notice for every company** (the first shared business table; everything else keeps the company wall). Columns: source (`pmmp`), portal id + official url (unique), procedure, reference, object, buyer name, buyer key, place, estimate centimes null, caution centimes null, qualification text null, submission deadline (timestamptz), site visit null, opening null, first seen, read at, parse status `ok` | `partiel` | `illisible`, missing fields. **Dedupe: unique (normalised n° AO, normalised acheteur)**; a second sighting updates nothing.
- `notice_import_runs` (started, ended, requests, new, already known, unreadable, stopped reason).
- `tenders.notice_id` null + unique (company, notice): a company follows a notice once.
- **Rights:** read = any member holding `tenders.view`, never the shop phone. Nobody writes through the API. A **new database login `erp_notice_importer`** may insert into these two tables and nothing else: the process that reads pages from the internet cannot see or touch any company's data.
- No new enum value for chatter (a notice has no chatter; the company's own `tender` has).

**Importer:** a command, `npm run import-notices`, started nightly by the server's own scheduler (same way as `purge-events`; no new service, no queue). Not part of the API process. Fetch with Node's built-in `fetch`; one HTML parser library to pick in MI0 (candidates `cheerio` or `node-html-parser`, licence and upkeep to check on their own pages; install = Ali's OK). Raw pages kept 30 days on the server disk for parser repair, then removed by the same command.

**Ops:** `tender_notices.list` (ListQuery: type, acheteur, lieu, deadline window, estimate range, caution up to, qualification text, words; closed notices hidden by default), `tender_notices.get`, `tender_notices.status` (last good run: "Mis à jour le …", or "import arrêté"), `tenders.create_from_notice` (`tenders.manage`; copies the fields into the company's own tender at stage `repere`, safe to repeat). The copy belongs to the company and can be corrected; the notice row is never edited by a company.

**The five ideas of `replica/marches-inspiration.md`, where they land**
1. **Deadline chip "J-12 · 09 déc. 2026, 10:00"**: green above 14 days, orange 7 and under, red 2 and under, grey once closed (8 to 14 days: neutral). One shared component, days computed by the server in Morocco time; used on notices, tender cards (M-MP-01), lists, the tender form and the Échéances calendar. Replaces the vaguer "countdown chip" of M-MP-01.
2. **Card fields** = the fields above, estimate in big digits, caution and qualification always on the card (the two things a BTP company checks first; neither aggregator shows them). Amounts `1 404 000,00 DH`.
3. **"Prêt à déposer ?" checklist**: already `tender_requirements` against the Drive papers with `expires_on` (ready only if valid on the deadline day). Added here: the ring on the card is green / orange / red (orange = a paper expires before the deadline but can be renewed, red = missing), and following a notice applies the paper template at once so the ring is never empty.
4. **Caution tracker**: already `guarantees` + M-MP-40. Added here: the total "argent bloqué en banque" (active + to release) on top of the list and on the Marchés home; a lost tender creates the activity "récupérer la caution provisoire"; a followed notice with a caution amount prepares the `provisoire` guarantee as `a_constituer`.
5. **Pipeline found -> won / lost -> contract**: Avis publiés -> "Suivre" -> `repere` -> `etude` -> `preparation` -> `depose` -> `gagne` / `perdu` (result: winner, amount, our rank) -> "Créer le marché" (`contracts.create_from_tender`). No new stage: the opening date shows on the card instead of a column.

**Screens:** **M-MP-05 Avis publiés** (list + cards, filters above, "Mis à jour le …" line, a notice already followed is marked) · **M-MP-06 notice sheet** (fields, missing ones marked "à vérifier sur le portail", buttons **Suivre cet appel d'offres** and **Ouvrir sur le portail**). Menu: Appels d'offres › Avis publiés.

**Tests:** parser on saved pages (real pages outside git in `C:\dev\erp-data\…`, invented ones in git); robots rules obeyed; pace and night budget with a fake clock; 403 / 429 / captcha stops the night; host allow-list and no off-host redirect; dedupe on n° AO + acheteur with spacing / case differences; unreadable page -> flagged row + run alert + exit code 0; 20 % rule stops the run; `erp_notice_importer` cannot select any company table (PG16); a member without `tenders.view` and the shop phone read nothing; follow twice = one tender; company A's followed tender invisible to company B; trial-ended company can read notices, cannot follow.

**Not in these slices:** saved searches and alerts, sector tree, results / PV / prévisionnels import, any second source.

**Cost:** no monthly cost, no new service. One library to install (Ali's OK). Needs the deployed server (P3), so MI1 can be built and tested on saved pages before, but only runs for real after deploy.

**Size of the app: XL** (about Ventes and Comptabilité together).

---

## 7. Overall build order — two lanes, pilot with three kinds of company

*Rewritten 2026-11-18 (Fable), third time, after Ali's decision "the pilot targets three kinds of company: construction (with fit-out; it is the Marchés publics company), workshops, distributors / wholesalers". It merges the construction layer (`2026-11-18-plan-construction.md`) and the wholesale layer (`2026-11-18-plan-wholesale.md`) into the two lanes. Replaces the two-company version of the same day (kept in `docs/_backup/2026-11-18-plan-new-apps.before-three-sector-gate.md`). Nothing was built or run for this section; branches, migration files and STATUS were read only.*

**Where we are (read in the repo today):** migrations built to `0077`, plus `0063` / `0064` (Drive). API steps A1 (sale price), A2 (Drive server half) and A3 (money A3 / A3b / `0077`, Achats reads A3c) are built and merged into `feature/plan-4b-web`. Web: W1 (lock / trial) and W2 (Ventes V5–V9) built; **W3 Comptabilité is in flight** (uncommitted files under `web/` today — nobody else writes there). S0 tool still waits for Ali's API-key run. Next API step ready to launch: **C1 chantiers** (brief in the construction plan §9).

### Lane rules

- **Web lane** = `web/` only, **one writer at a time**, on `feature/plan-4b-web`.
- **API lane** = `api/` + `contract/` + `db/`, each step in its own worktree and branch cut from the tip of `feature/plan-4b-web` (plus any API branch not merged yet that it builds on). **New 2026-11-18: at most two API steps open at once, one per track** (below). Each brief lists the files it owns; **no file is in two open briefs**. The shared files (`db/src/permissions.ts`, the registry index, the contract index, the "last migration" pin, `db/README.md`) are written **only in a step's last commit, after it is rebased on whatever the other track merged**. One merge at a time; the second to merge re-runs Postgres 16 from an empty database.
- **Side lane** = `tools/` and `docs/` only. No migration, never touches `web/`, `api/`, `contract/`, `db/migrations/`.
- An API step is merged into `feature/plan-4b-web` only after its check (and its REVIEW STOP when marked). The web step that needs it starts after that merge. `main` moves only at a block sign-off, with Ali's OK.
- **Migration numbers** are the reserved ones of §2. A lower number may merge **after** a higher one only if it restates no function or trigger that a merged higher file restated; the reviewer proves it with one Postgres 16 run from an empty database. If not, it takes the next free number when its branch is cut. **Known case:** `0083` (BTP quotes) restates the quote line functions that `0089` (price lists) touches first, so `0083` will take a new number.
- **Next free migration: `0098`** (was `0074`, `0078`, `0087`, then `0097`; moved by the wholesale plan, which reserves `0087`–`0096`, then by `0097_ai_knowledge` on `feature/sector-ai`, not merged). Built: up to `0061`, `0063`, `0064`, `0074`–`0077`; `0097` ai_knowledge on feature/sector-ai. Reserved and not built: `0062` set-up, `0065` inbox, `0066` tasks / timesheets, `0067` crm, `0068` tenders, `0069` notices, `0070` contracts, `0071` décomptes, `0072` wa, `0073` marchés AI; construction `0078`–`0086`; wholesale `0087` enums, `0088` barcodes / packaging, `0089` price lists, `0090` customer credit, `0091` sales reps, `0092` instrument portfolio, `0093` delivery returns, `0094` delivery rounds, `0095` batch expiry / trace, `0096` commissions. The lead copies this line into `STATUS.md` (its two "next free: 0074" lines are stale) and updates it at every branch cut.

### What decisions 6 and 7 add to the slices

- **Decision 7 (cost and journal per marché) = no second cost engine.** The database already ties supplier-bill lines and confirmed expenses to a project (`0026`, `0034`) and `app.project_actuals` already has materials, labour and other. Added: **PJ1** gives the "other" figure by kind (sous-traitance, matériel, transport, frais bancaires, pénalités, autre) and one read op `projects.journal` (dated events of the project and of its linked records, from chatter + the records' own dates); **MP3a** makes every contract own a project; **MP3b** feeds penalties, retenue and "owed by the State" into the same Bilan. Builder checks first whether `0034` expenses already carry a category.
- **Decision 6 (AI in the four steps) = four small slices on the inbox's AI module (S1), each with its own measured test and spend OK:**
  - **AI-2 = MP5** read the DCE (after the G-tender test).
  - **AI-3** pre-fill the bordereau from costs and past prices (suggestion only; price stays a person's, Checker confirms).
  - **AI-1** rank notices per company + "3 appels d'offres pour vous" (needs MI1 and a company profile: trade, qualification / classe, region, caution ceiling). Spoken Darija summary waits for the voice decision.
  - **AI-4** inbox classes for ordre de service / PV / attachement, filed on the contract (needs S1, S2, MP3a).
  - Tables for these (company tender profile, notice scores, file readings) = **`0073_marches_ai`**, REVIEW STOP (AI path). The AI never submits, never writes to the buyer.
- **MP0 is split** so Marchés does not wait at the start: **MP0a** nature = works (the only verified set; Ali confirms) gates MP1. **MP0b** real files gate the MP3b reconciliation and the AI tests. The expert check of the default set and papers list gates **pilot use**, not the build (values are per contract, ticked by the Checker, templates marked "to check").

### API lane — two tracks

**Track M (long pole: Projets -> Marchés).** Nothing in it may wait for a sector step.

| # | Step | Migration | Review | Waits on |
|---|---|---|---|---|
| A1–A3 | Sale price · Drive server half · money and Achats reads | `0061`, `0063`, `0064`, `0074`–`0077` | done | — |
| A4 | **PJ1 Projets**: tasks, stages, timesheets, cost by kind, `projects.journal` (`timesheet_lines.source` = checked text, for C8) | `0066` | **REVIEW STOP** (owner-only cost figure; hand-checked case) | nothing — **launch now, beside C1** |
| A6 | **MP1 tenders** (+ `company_qualifications`, construction C-11) | `0068` | **REVIEW STOP** | A4. **Ali: MP0a** (works first) |
| A7 | **MP3a contracts — public and private from day one** (table `contracts`, `client_kind`, `direction`; Ali's decision) | `0070` | **REVIEW STOP** | A6 |
| A8 | **MP3b décomptes / situations**, invoice from one, holdbacks, payment clocks (public only), interest | `0071` | **REVIEW STOP (money)** + reconciled to a real contract to the centime | A7. **Ali: MP0b** files; accountant |
| A9 | **MI1 notice import** | `0069` | **REVIEW STOP** | A6; MI0 probe. **Ali:** public page on mosaid.ma |
| A5 | **S1 inbox** + server AI module, upload path | `0065` | **REVIEW STOP** | **Ali: S0 run + spend OK.** Takes the first free slot of either track once that is done |
| A10 | **Marchés AI**: MP5, AI-3, AI-1, AI-4 | `0073` | **REVIEW STOP** each | A5, A6 (AI-1: A9; AI-4: A7). **Ali:** G-tender run |
| A11 | Block 4 read ops (owner home, Checker list), deploy preparation, backup + restore drill | none expected | security read of the deploy notes | **Ali:** server, DNS, backup box, key copies. **Needed by the first gate: pulled forward, see "What moved"** |

**Track S (sectors: site core, wholesale order core).** Each step is independent of track M unless the last column says so.

| # | Step | Migration | Review | Waits on | Gate |
|---|---|---|---|---|---|
| A14 | **C1 chantiers** | `0078`, `0079` | **REVIEW STOP** (row rule) | nothing — **launch now** | construction |
| A15 | **C2a pointage** | `0080` | **REVIEW STOP** (personal data, wages) | A14 first green run | construction |
| A22 | **G1 + G2 barcodes, packaging, price lists, line discount** | `0087`–`0089` | **REVIEW STOP** (sale documents, price visibility) | A15 merged (slot) | wholesale |
| A23 | **G3 customer credit**: ceiling, block, release, hold | `0090` | **REVIEW STOP (money)** | A22 (slot) | wholesale |
| A16 | **C3 site diary** (upload path; inbox classes after A5) | `0081` | normal + security read | A14 | construction |
| A24 | **G4 reps**: portfolio, own-rows rule, zones, `salesperson` dimension | `0091` | **REVIEW STOP** (row rule) | A23 | wholesale |
| A25 | **G5 portfolio**: instruments list, deposit slip, statement, late bills | `0092` | **REVIEW STOP (money)**, small | slot | wholesale |
| A26 | **G6 bon de retour** (return before invoice) | `0093` | **REVIEW STOP** (stock + invoiceable qty) | slot | wholesale |
| A17 | **C8 cost bridges**: pointage -> timesheet lines, costs by lot | `0086` | **REVIEW STOP** (cost figure) | **A4**, A15 | construction |
| A18 | **C6 private contract extras**: advances, réserves, avenant budget | `0084` | **REVIEW STOP (money)** | **A8** | construction, if a private contract runs |
| A28 | G8 lots: expiring list, trace, expired refusal | `0095` | normal | slot | wholesale, only for dated goods |
| — | **Gates** (below) | | | | |
| A27 | G7 delivery rounds, driver, collections | `0094` | **REVIEW STOP** | A26 | after the wholesale start |
| A19 | C4 machines | `0082` | normal | A14 | after the construction start |
| A20 | C5 BTP quotes (sections, métrés, library) | next free at the cut (was `0083`) | **REVIEW STOP** | A14, A7, A22 | after; **first** if the construction company is mostly fit-out for private clients |
| A21 | C7 subcontracts | `0085` | **REVIEW STOP (money)** | A8 | after |
| A29 | G9 commissions report | `0096` | normal | A24 | after |
| A12 | S3 WhatsApp webhook + senders | `0072` | **REVIEW STOP** | deploy; **Ali:** Meta set-up | after |
| A13 | CR1 CRM; first-run set-up (T2) | `0067`; `0062` | normal | **Ali's** answers | after |

Order inside track S is construction, wholesale, construction, wholesale on purpose: both sectors move, and the reviewers never get two money stops of the same family in a row. If Ali names one sector as first to start, its steps go first; nothing else changes.

### Web lane (`feature/plan-4b-web`, one writer)

| # | Step | Needs from the API lane | Review | Gate it serves |
|---|---|---|---|---|
| W1, W2 | Lock + trial · Ventes V5–V9 | done | Block 2 sign-off still to do (Ali's OK for `main`) | all |
| W3 | **Comptabilité** (built 2026-11-18, QA next) | A3 | QA; money screens = security check | all |
| W4 | **Achats** (built 2026-11-18, QA next: stock + money) | A3c | QA | all |
| W5 | **Drive** D2 (built 2026-11-18, QA next; decision 10 still open on the server) + W12b "Documents N" on every form (to do) | A2 | QA; gates 1-3 | all |
| W7a | **Inventaire** (depots, transfers, stock by place) | ops exist | QA | all |
| GW1 | Packaging + barcode on product and lines, price lists, Remise % | A22 | QA; price visibility per role | wholesale (done here because it changes the Ventes forms just built) |
| GW2 | Credit on the customer, blocked order + release | A23 | QA; money screen | wholesale |
| W7b | **Fabrication** | ops exist | QA | workshop |
| W8 | **Projets**: boards with drag, timesheets, Bilan, journal (built 2026-11-18, QA next) | A4 | QA; owner-only figures per role | workshop, construction |
| CW1 | Chantier screens | A14 | QA; site row rule per role | construction |
| W12 | **Contacts -> Employés -> Paramètres** (users, roles, devices) | ops exist | QA; security check | all |
| CW2 + CW3 | Pointage + journal de chantier (phone width first) | A15, A16 | QA | construction |
| GW3 | Rep phone screens, Vendeur fields, V-14 | A24 | QA; rep row rule | wholesale |
| GW4 + GW5 | Portefeuille, remise en banque, relevé · bon de retour, scan screen | A25, A26 | QA; money screens | wholesale |
| W9 | **Checker waiting list** | A11 read ops | QA | all |
| W13 | **Block 4 pilot set**: L2 face login -> L4 shop floor -> L3 owner home -> L1 picture layer | A11 | REVIEW STOP on L2 | workshop (L3 owner home: all) |
| — | **Deploy P3** | A11 | Fable final review | first gate |
| W6 | Inbox S2 (upload path) | A5 | QA | construction |
| W10 | Marchés, win half + Avis publiés | A6, A9 | QA; our own baselines | construction |
| W11 | Marchés, run half (contracts, situations, payments) + AI panels | A7, A8, A10 | **REVIEW STOP: Marchés sign-off** on the real contract | construction |
| CW-C6 | Private contract extras (advance, réserves) | A18 | QA; money screen | construction, if a private contract runs |
| W14 | GW6 Tournées + driver phone; GW7 lots, commissions; CW4–CW6; CRM; set-up screens; WhatsApp senders | A27, A28, A29, A19–A21, A12, A13 | QA | after the starts |
| W15 | Phones P1 / P2 (outbox); remaining catalogue apps | — | as Plan 4b | after |

- [x] **W3 built 2026-11-18** on `feature/plan-4b-web` (web/ only, 4 commits f8b5d54 … 9256a83 + gates commit; not merged): Tableau de bord (accounting.dashboard, null section = no card), Factures clients / Notes de crédit / Paiements (Enregistrer un paiement, Allouer, Annuler le lettrage, statuts déposé / encaissé / rejeté / annulé, PIN, one event id per dialog), Factures fournisseurs sans pièce (Checker, auto-approuvé flag, pièce jointe une fois, file_in_use), paiements fournisseurs, Fournisseurs (suppliers.*), Paramètres (owner switches, PIN) + Taxes. Missing fields / ops: `web/replica-spec/C-00-comptabilite.gaps.md`. Not in W3: aging / VAT / invoice-analysis screens (data exists), Checker list (W9).

- [x] **W8 built 2026-11-18** on `feature/plan-4b-web` (W8a + W8b; not merged; QA next): first commit `project_task` in the chatter `RecordType` + label (ruling 6); `@dnd-kit/core` 6.3.1 pinned; one shared drag board (`web/src/views/kanban/DragBoard.tsx`: drop = "after which card", `tasks.set_stage`, columns read again, refusal = card back + sentence). Projets kanban / list / form (lifecycle Accepter · Clôturer · Annuler · Rouvrir by canManage / canClose, closed = read-only, `project_not_closable` sentence + link to À valider), PR-11 dialog, board of one project (quick create, stage dialog with the "Étape de clôture" note, + Étape), tasks list / cards / calendar / form + sub-tasks, Feuilles de temps (lines, À valider with Valider on the ticked lines, par employé, line form, task / project tabs; h:mm, no future day, lock on validated lines, no-cost and step-overlap flags), Bilan (costs.view only, not fetched otherwise, figures = `projects.sheet`), Journal (projects.manage, `before` = last item), analysis, tags. Gaps / missing ops: `web/replica-spec/PR-00-projet.gaps.md`. Board of one project = Odoo 20 trial capture only (behaviour, no gate).

- [x] **W10a built 2026-11-18** on `feature/plan-4b-web` (web/ only + the contract RecordType; not merged; QA next): first commit `tender` / `guarantee` in the chatter `RecordType` + labels, French labels of the three check subjects; Marchés publics tile (tenders.view; achats none), menus (live: Appels d'offres, Cautions, Échéances / Configuration = "not built" until W10b; replica-only: Avis publiés, Marchés, Décomptes, Paiements, Analyse); M-MP-01 board by stage on the W8 drag board (drag only Repéré / Étude / Préparation, a drop elsewhere goes back with its sentence; card = buyer, object, estimate, J-n chip from the server, papers ring, caution, qualification, dépôt / ouverture, official link), M-MP-02 list, create dialog (portal link checked against the contract's PortalUrl, one event id), M-MP-10 form (statusbar, Go / No-go, Demander la vérification, Marquer déposé + PIN, Gagné, Perdu, Annuler; Résumé with "prêt à déposer ?" incl. caution active + vérifiée; Lots; Dossier; Bordereau HT with the per-lot foot from `tender_lines.list` totals, paste import with preview, owner-only cost / "Prix depuis l'estimation"; Résultat), late filing (Casablanca text time + note 10–500 + receipt into the tender folder), M-MP-11 lost dialog, Cautions list. Gaps / missing ops: `web/replica-spec/M-MP-00-marches.gaps.md`.

- [x] **W10b built 2026-11-18** on `feature/plan-4b-web` (web/ only; not merged; QA next): Vérification reviews of `tender_bid` (M-MP-12: file left, lines right with the server's per-lot foot, no cost), `guarantee` and `company_qualification` (revision asked vs now; self-approval refusal in French; unknown types still "non pris en charge"); M-MP-40 Cautions list / board / form with "Argent bloqué en banque" (tenders.aggregate), Activer, Demander la vérification; M-MP-03 Échéances (tenders.calendar by month); Pièces à renouveler (vault.expiring, red / orange / green, link to Documents); M-MP-90 Configuration (qualifications, paper templates with "à vérifier"). e2e + e2e:api on the screens; baselines M-MP-03, 12, 40, 90, pièces. Gaps #8–#15 in `web/replica-spec/M-MP-00-marches.gaps.md`.

If the web lane is waiting for an API step, it takes the next step that is not blocked rather than standing still. The table is in the order that lets the gates close **workshop, then wholesale, then construction** (construction has the longest API chain). The total work is the same in any order.

### Pilot gate — three kinds of company

**0. Common base (all three):** Ventes complete (W2), Comptabilité (W3), Achats (W4), Inventaire with several depots (W7a), Drive with the nightly backup copy and one restore drill done (W5, A11), users / roles / devices (W12), the Checker list (W9), owner home (L3), trial + lock (W1), deploy with the security headers (P3).

**1. Workshop (manufacturing):** Fabrication (W7b), Projets with the Bilan (W8), Block 4 pilot set: face login, shop floor with tasks, picture layer (W13).

**2. Construction / fit-out — it is the Marchés publics company:**
- Projets with the Bilan (W8); Marchés win + run (W10, W11) on contracts that are **public or private** (A7, A8); one real contract's décomptes reconciled to the centime; notice import running, or stopped on purpose with the pasted link as fallback (A9); inbox by upload (W6); the AI steps that passed their measured test (A10; a failed step stays off, the screen works by hand).
- **Site core** in use on one real site: chantier, lots, site store (A14, CW1); roll call by the site chief with day labourers added on the spot and office validation (A15, CW2); diary by upload (A16, CW3); labour from pointage in the Bilan (A17).
- **Only if the company has a private contract running:** advances and réserves (A18), and that contract's situations reconciled to the client's figures.
- Not in its gate: machines, BTP quotes with métrés, subcontracts, WhatsApp photos, worker kiosk.

**3. Wholesaler / distributor:**
- Packaging units and barcodes on products and lines; price lists per customer with quantity prices, customer exceptions and line discount (A22, GW1).
- Credit ceiling, blocked order, release with PIN, hold after a bounced cheque (A23, GW2).
- Reps with their own customers, orders drafted on the phone **online** (A24, GW3).
- Cheque / LCN portfolio, bank deposit slip, customer statement (A25, GW4).
- Return before invoice; one invoice from the month's delivery notes (exists) (A26, GW5).
- Signed delivery note = photo attached to the note (W12b); transfers between depots (W7a).
- Lots / expiry list and trace (A28) **only if it sells dated goods**.
- Not in its gate: delivery rounds and the driver phone, offline phone, commissions, AI reading of handwritten orders, WhatsApp orders.

**4. Papers, all Ali's:** lawyer's CNDP view (hosting, Drive, AI provider; + worker ID photos and faces for construction; + signatures and shop-front photos for wholesale); accountant's answers (retenue, penalties, keeping period, invoice mentions; day labourers and CNSS; loi 69-21, cash sales, discounts on invoices); expert check of the "Travaux — CCAG-T 2016" set and the papers list; Drive master key in its two places; real files of each sector outside git (C0, G0, MP0b).

**5. In no gate:** CRM, WhatsApp number, voice notes, first-run set-up (T2), public sign-up (T3), phones.

**Recommendation — Ali's call: three gates, three starts.** Each company starts the day the common base and **its own** list are done; the first start also needs the deploy. Expected order: workshop, wholesaler, construction. One start date for all three would mean the workshop and the wholesaler wait for Marchés (XL) with nothing to gain, and three companies' first-week problems arrive the same week.

### What moved, and why (against the two-company version)

| Moved | From -> to | Why |
|---|---|---|
| Pilot gate | one gate, two kinds -> common base + one list per kind | Ali's decision: three kinds of company |
| Inventaire, Checker list, owner home | workshop only -> common base | a site store and a wholesaler's depots are stock; legal-text checks and the owner's screen concern all three |
| Projets with the Bilan | "both" -> workshop + construction | a wholesaler has no projects |
| Construction site core (A14–A17, CW1–CW3) | "proposed, if Ali says yes" -> inside the construction gate | Ali's decisions on the construction plan |
| A7 / A8 contracts | public -> public and private from day one | Ali's decision; avoids restating money functions later |
| API lane | one writer -> two tracks, one writer each, shared files last | the Marchés chain is the long pole and must not queue behind sector steps; owned-files rule keeps "never two writers on the same files" |
| A4 PJ1 Projets | after Drive, in line -> launch now, beside C1 | it heads the longest chain (A4 -> A6 -> A7 -> A8) and C8 needs it |
| A5 S1 inbox | fixed place after PJ1 -> first free slot after Ali's S0 run | it is blocked by a human step, not by code |
| A11 (owner home / Checker reads, deploy prep, backup drill) | last before the gate -> before the **first** gate | the workshop can start before Marchés is done |
| Wholesale order core (A22–A26, GW1–GW5) | not planned -> track S and the web lane, before its gate | new layer; GW1 right after Inventaire because it changes Ventes forms just built |
| W7 Inventaire -> Fabrication | one step -> W7a (all) and W7b (workshop) | only half of it is common |
| `0083` BTP quotes | reserved number -> next free when cut | it will be cut after `0089`, which touches the same quote lines |
| Next free migration | `0087` -> `0097` | wholesale reserves `0087`–`0096` |
| Rounds / driver phone, machines, BTP quotes, subcontracts, commissions | — -> after the starts | size; none blocks a first month of real use |

**Size added before the gates:** construction site core about one L; wholesale order core about two L (API S + L + M + M + S + M; web M + S + M + M + M). With staggered starts neither delays the workshop.

### Briefs

Launched or ready, text elsewhere: **C1 chantiers** and **C2a pointage** — construction plan §9 (C2a is cut from C1's branch at C1's first green run; its shared lines go in after C1 merges). The three briefs of the earlier version (Drive, G-tender, ops audit) are done or delivered.

**The next two API briefs after C1** (neither touches `web/`):

**Brief PJ1 — Projets, server half** (dev-builder, Opus; **track M; may start now, beside C1**)
- **Goal:** §4 of this plan: `0066_project_tasks_and_timesheets`, the ops `projects.*`, `tasks.*`, `task_stages.*`, `project_tags.*`, `timesheets.*`, cost by kind in the "other" figure, `projects.journal`; codes `tasks.manage`, `timesheets.log`, `timesheets.approve`.
- **Branch:** `feature/projets-api`, own worktree, cut from the tip of `feature/plan-4b-web`.
- **Files owned:** `db/migrations/0066_*.sql`, `db/test/project-tasks-*.test.ts`, `db/test/timesheets-*.test.ts`, `contract/src/ops/projects.ts` (new), `api/src/registry/projects.ts` (new), `api/test/projets-*.test.ts`. Shared files (permissions, the two indexes, the pin, README) **in the last commit only, rebased on C1 if C1 merged first**. Nothing under `web/`.
- **Rules:** `timesheet_lines.source` is a **checked text** (`manual`, `shop`; `attendance` comes with `0086`), not an enum; `projects.customer_id` is added here and nowhere else (builder checks `0023` / `0028` first); `app.project_actuals` is restated once, and returns the same figures for a project without timesheet lines (existing suite green, untouched); hourly cost never returned without `costs.view`; `set_stage` positions assigned by the server; no install.
- **Done when (outputs pasted):** the DB and API test lines of §4, the hand-checked case (two runs + three timesheet lines), two concurrent drags on Postgres 16, PGlite + Postgres 16, a run from an empty database with every merged migration + `0066`; earlier suites green; root typecheck clean.
- **Then:** Sonnet security read (cost figure, rights per role) + Fable verdict before merge. **Report:** Done · Tested · Failed · Left · Your call.

**Brief G1+G2 — packaging, barcodes and price lists, server half** (dev-builder, Opus; **track S; starts when C2a is merged**)
- **Goal:** wholesale plan §4: `0087_wholesale_enum_values`, `0088_item_barcodes_and_packaging`, `0089_price_lists`; ops `items.find_by_code`, the new `items.save` keys, `price_lists.*`, `price_list_rules.*`, `customer_prices.*`, `prices.for_line`; `listPriceCentimes` / `discountBp` on quote and order lines; code `pricelists.manage`.
- **Branch:** `feature/pricing-api`, own worktree, cut from the tip of `feature/plan-4b-web` after C2a's merge.
- **Files owned:** `db/migrations/0087_*.sql`–`0089_*.sql`, `db/test/pricing-*.test.ts`, `db/test/barcodes-*.test.ts`, `contract/src/ops/pricing.ts` (new), `api/src/registry/pricing.ts` (new), `api/test/pricing-*.test.ts`; in `contract/src/ops/{catalog,sales}.ts` and `api/src/registry/{catalog,sales}.ts` **only the keys named above** (no other open brief lists these four files: the lead checks before launch). Shared files in the last commit. If a contract type forces a web fixture, stop and say so.
- **Rules:** the net unit price stays the only figure the totals read; **no invoice, credit-note or totals function is restated**; the discount rule is a trigger on the two line tables (if the builder finds it cannot be done without restating `app._create_quote` or the order writer, he stops and reports before writing); the server still never fills a missing price (`price_required` stays); `app.price_for` answers in the company's current HT / TTC mode and returns null without `sale_prices.view`; nothing reaches the shop phone; first match wins, no formula chains; no install.
- **Done when (outputs pasted):** the hand-written price case of the wholesale plan §8 (eight calls, HT and TTC company), the one-centime refusal, role matrix (owner, ventes, finance, Checker, rep, shop phone), barcode lookup across the company wall, PGlite + Postgres 16 from an empty database; every earlier quote / order / invoice suite green and untouched; root typecheck clean.
- **Then:** Sonnet security read (price visibility, sale documents) + Fable verdict. **Report:** Done · Tested · Failed · Left · Your call.

Not launched now, and why: **G3 credit** restates nothing but reads `document_open` and adds triggers on orders and delivery notes — it follows G2 on the same track; **MP1** needs PJ1; **S1** waits for Ali's S0 run; **MI0 probe** waits for the public page on mosaid.ma; **C3** follows C1.

## 8. Risks

1. **Scope.** Four apps add roughly one more "Block 3". Marchés alone is XL. Since Ali's decision 1 Marchés is inside the pilot gate (§7), so the pilot date moves later by about the size of Marchés; only CRM, WhatsApp and the set-up wizard stay after it.
2. **Legal figures.** Only works contracts and the payment-delay decree were read in the official text. A wrong default on a bid or a décompte is the design's named failure. Brake: values per contract, Checker tick, empty defaults for unverified natures, reconciliation to a real décompte before sign-off.
3. **The 2016 CCAG-T under the 2023 decree.** Its cross-references point at the old decree. A lawyer or a practising tender officer must confirm nothing in it was overridden.
4. **Master key of the Drive.** Lost key = lost files; leaked key + stolen disk = readable files. Needs a written key procedure before real documents go in.
5. **One disk.** Until the second-place backup exists, the Drive must not be sold as "safe".
6. **Folder rights are a new access rule** on top of roles. Two rules that both must pass are easy to reason about but must be tested as a matrix; this is the D1 review stop.
7. **Holdbacks change the receivables picture.** A mistake shows wrong "who owes us" totals. Brake: existing aging suite unchanged with no holdback; review stop.
8. **Timesheets + step taps can double-count labour.** Flagged, not blocked; watch in the pilot.
9. **Catalogue gaps** (task board of one project, CRM lost dialog and quick add, Documents inspector and upload). These need the trial account sign-in that is still waiting; without them those screens are built on provisional values.
10. **Notice import depends on the portal** (§6.10): it has no written rule for or against reuse, it answered 403 to a plain automated request on 2026-11-18, and its pages can change without notice. If it refuses us or changes, entry is by hand (pasted link) until fixed. A postponed deadline is not seen when a notice is read only once.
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
12. Notice import (§6.10): which public page and which general contact address go in the importer's user agent (needs the product's web address; no personal name or e-mail)?
13. Notice import: each notice is read once. Allow one more read, only for notices a company follows, at J-7 and J-2, to catch a postponed deadline (recommended)? Without it the card can show an old date.
14. Notice import: OK to install one HTML reading library (free, picked in MI0)?

**Legal / expert checks (lawyer, accountant, or a tender officer)**
- Décret 2-22-431: text in hand; list of papers per envelope; caution provisoire rule (art. 24); what replaced the old articles the CCAG-T cites.
- Supplies and services: which general conditions apply, with their caution, retenue, penalty and guarantee figures.
- Price revision and advance payment rules.
- Accountant: how retenue de garantie, penalties and withholding at source are booked; how long business papers must be kept; "DH" on décompte invoices.
- marchespublics.gov.ma: Ali decided 2026-11-18 to import the public notices without asking the TGR (§6.10). Still worth one question to the lawyer: any rule on reusing the portal's public notices inside a paid product.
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
5. **Tender notices are public: automatic import, official portal only.** "Les marchés publics is public for everyone": Mosaid imports notices by itself from marchespublics.gov.ma, and only from there (not j360, not maroc-business: their terms forbid it). No permission request to the TGR. Polite rules, fields, slices MI0-MI2 and migration `0069`: §6.10. The pasted link stays as the fallback.

## V6 API ruling (Fable, 2026-11-18)

Read: `feature/plan-4b-v6-api` (edba3b9, a627c30; base 5854ca5), `api/test/items-v6.test.ts`, `app.save_item` (0041), the `item_costs` policy (0013), `prices_include_vat` (0028), the partner placeholder (verdict V4 §6).

1. **Unit cost = `costs.view` AND `stock_value.view`: ACCEPTED.** Same rule as the run output value (0050). Quantity is shown to every member, so a unit cost alone gives the stock value away. One change: write both checks in the SQL `CASE` (stock.items and items.get). Today the second one holds only because of the `item_costs` policy; the rule must not depend on a policy somebody may loosen later. Tests stay as they are.
2. **Product without photo: ACCEPTED.** `app.save_item` create without `photo_path` stores `placeholder:web` (same constant as customers, `PHOTO_PLACEHOLDER_WEB`). A photo that is sent must still be `file:<uuid>`; on update the key cannot be emptied or set back to a placeholder (`invalid_event`); a client can never send a `placeholder:` text itself. Imported products already carry `placeholder:odoo-import`, so the screens draw a placeholder already.
3. **Sale price: ACCEPTED with three changes.** Table `item_sale_prices (company_id, item_id PK, price_centimes >= 0 and under the existing amount cap, vat_rate_bp NOT NULL and active in the company's `vat_rates` else `invalid_rate`, price_includes_vat NOT NULL, updated_by, updated_at)` + audit; RLS read = own company + `sale_prices.view`; no direct write grant.
   - **Change 1: `price_includes_vat` on the row** (copied from the company setting at write, as quotes / orders / invoices do). Without it, flipping the company setting would turn every stored HT price into a TTC price in silence (about 17 % lost on each new quote at 20 % VAT). Reads always answer in the company's **current** mode; the conversion is one SQL function, server side, never in the web.
   - **Change 2: one write path.** `app.save_item` gains the keys `sale_price_centimes` + `sale_vat_rate_bp` and calls `app.set_item_sale_price` in the same transaction (the form saves in one go; no new op, so the trial "every write op" list does not change). Rights for these keys: `catalog.edit` + `sale_prices.view`, else 403 and nothing is saved. No PIN (a default, not a money move). `sale_price_centimes: null` deletes the row (audited). The price is **per base unit**.
   - **Change 3: reads.** `salePriceCentimes` + `saleVatRateBp` on `stock.items`, `items.get` **and `items.list`** (check which op feeds the quote line picker; that one must carry it); null, not 0, without `sale_prices.view`; never sent to the shop phone.
   - **Quote lines: yes, as a pre-fill in the web only.** Picking an item on a line fills unit price + VAT rate from the item when the line's unit is the base unit; the user can overwrite; changing to another unit empties the price. The server does **not** fill a missing price: `price_required` stays, a line keeps the price it was written with, and a later price change never touches an existing document. Not in this slice: price per other unit, price lists per customer, loading Odoo's `list_price` in the importer (own small task; Ali to say if his Odoo prices are HT).
4. **Number: `0061_item_placeholder_and_sale_price`** (one file: both parts restate `app.save_item`). Review: Sonnet security read of the read rule and the 403 path, then merge; no second Fable verdict unless Sonnet finds a high. No branch has a migration above 0060 (checked), so the reserved list moves up by one: set-up 0062, enums 0063, drive 0064, inbox 0065, tasks / timesheets 0066, crm 0067, tenders 0068, contracts 0069, décomptes 0070, wa 0071. Same day, the notice import (§6.10) took 0069, so the final list is: tenders 0068, **notices 0069**, contracts 0070, décomptes 0071, wa 0072. Updated in this file, in the WhatsApp plan and in the lock / trial verdict (its two T2 lines).

**Tests to add (api, PGlite + PG16):** create without photo -> `placeholder:web`; update with an empty photo -> 400; price read null for a role without `sale_prices.view` and absent for the shop phone; write refused with `catalog.edit` alone (the item fields of the same call not saved either); inactive rate -> `invalid_rate`; company wall (another company's item id -> `not_found`); flip `prices_include_vat` -> the read answers the converted price, the stored row unchanged; null deletes + one audit line; a read-only (trial ended) company cannot write it.

## Ali's decisions (2026-11-18, continued)

6. **AI assists all four steps of Marchés publics, in this order:** (1) find & rank notices for each company (trade, qualification/classe, region, past wins, affordable caution) + daily "3 tenders for you" with a spoken Darija summary; (2) read the DCE (RC, CPS, BPU) → caution, papers, qualification, visite/ouverture, penalties, payment terms, risky clauses → plain summary + "ready to bid?" checklist against Drive papers with expiry; (3) pre-fill the bordereau des prix from the company's costs and past prices with a margin suggestion (person decides every price, Checker confirms) + bid file list; (4) after award, read OS / PV / attachments sent by photo or WhatsApp and file them on the contract, prepare décomptes, warn on delays, penalties, late payment. AI suggests, a person confirms; it never submits a bid or sends anything to the buyer. Cost measured first on Ali's real tender files (MP5 test).
7. **Full cost and event tracking per marché:** every cost incurred during a marché is tied to it — purchases and supplier bills, stock used, labour/timesheets, subcontractors, equipment, transport, bank fees for cautions, penalties — plus a timeline of everything that happened (OS, visits, PVs, décomptes, payments, messages, documents). The owner sees, per marché: budget vs real, margin so far and at completion, money blocked (cautions, retenue), money owed by the State, and the journal. Reuse Projets (project_actuals, "Bilan" planned vs real) — a public contract owns a project — rather than a second cost engine.
8. **Notice importer:** re-read followed notices at J-7 and J-2 — yes. HTML parser library — OK to install when MI1 is built. Importer identity: **mosaid.ma** (registered 2026-11-18, active; mousaid.ma also owned — can redirect) with a public page + general contact address, no personal data.
9. **Odoo sale prices (`list_price`) are HT** — a later price import stores them with price_includes_vat = false.

## Verdict D1 (Fable, 2026-11-18) — Drive server half

Read: `feature/drive-api` (a4515a6, d2fd495, b72b9d8, 2051a45; base 7de25bd): `0063`, `0064`, `api/src/files/{routes,crypto,store,drive-sniff,backup}.ts`, `api/src/registry/drive.ts`, `contract/src/ops/{drive,files}.ts`, config, the pinned tests; `feature/money-a3` (d04c351) `0074` / `0075` for the merge. **Nothing was run by me**: this verdict is a read; the builder's pasted runs and the Sonnet security read stand for the tests.

**Verdict: FIX FIRST (4 small fixes in the branch, then merge without a second Fable verdict; Sonnet re-reads F1-F3).** The core is sound: key per company wrapped by the master key, a key per file, every chunk checked before it leaves, truncation and swapped chunks refused, plain bytes never on disk, file row hidden unless a visible version points to it, folder rule AND record rule, versions and log immutable, quota under a row lock, internal key ops not reachable through `/v1/op`.

### Fix before merge (all inside files the branch already owns)

- **F1 — a script can be stored and handed back under its own name (hole).** `text/plain` accepts any UTF-8 text and the document name is free, so `devis.bat` / `.cmd` / `.ps1` / `.vbs` / `.js` / `.hta` / `.html` passes and comes back as an attachment under that name. D-3 says nothing executable; the inbox will later file papers sent by outsiders. Fix: the download name's extension is decided by the stored type, on the server: pdf -> `.pdf`; jpeg -> `.jpg` / `.jpeg`; png; webp; docx; xlsx; text -> `.txt` / `.csv` only. A name with another (or no) extension gets the type's extension added (`devis.bat` -> `devis.bat.txt`). The same rule in `drive_documents.create` / `rename` is welcome, but the file route is the wall. Tests: a `.bat` text and a `.html` text download as `.txt`; a docx named `.docm` downloads as `.docx`.
- **F2 — the RH folder is open to every office role by default.** A folder with no rule = everyone with `drive.view` (+ write with `drive.upload`), and system folders are created with no rule: ventes, achats, production and the Checker can read a contract or an ID copy dropped in RH. Fix in `app.drive_level`: when no rule is found up the chain and the root is the system folder `rh`, the caller also needs `employees.view` (else `none`). Other system folders stay open. (Marchés adds `tenders.view` for `marches` in 0068.) Tests: the ventes role sees nothing in RH; rh and the owner do; an explicit rule on RH still wins.
- **F3 — master key at start.** (a) `NODE_ENV=production` or `COOKIE_SECURE=true` and no `FILES_MASTER_KEY` -> the API refuses to start (`config_invalid: FILES_MASTER_KEY`). Dev and tests keep "starts, Drive answers 500". (b) At start, when at least one `company_file_keys` row exists, the server must open one of them with its key, else it refuses to start. Reason: with a mistyped or new key under the same label, old companies fail closed but a **new company would get its key wrapped by the wrong master key**, and its files would be lost the day the right key comes back.
- **F4 — daily count caps: Drive counted apart.** Today Drive files share the 100 files / person / day and 500 / company / day with photos, bills and (soon) the inbox: a person filing the company's papers on day one blocks his own photos, and one tender file can hold more than 100 pieces. In `app.register_file`: photos / documents keep 100 and 500, counted without Drive rows; Drive gets its own 300 / person / day and 1 000 / company / day; Drive stays outside the daily byte caps (the quota is its byte limit). Cheap now; after the merge it means restating a 90-line function.

### Rulings on the builder's points

1. **Files outside the brief: all accepted.** config / server (the key has to enter somewhere), registry index + files (`enc` on the internal `files.get`), contract `files.ts` (kind `drive`, three mimes), the backup CLI, `db/src/permissions.ts`, the pinned counts (45 -> 48 codes, last migration). Each is forced by the slice; none changes an earlier behaviour. The brief's "its lines in `api/src/op-registry.ts`" was my error: the file is `api/src/registry/index.ts`. Raw body instead of multipart stays.
2. **Key unset:** F3. **Rotation:** not before the pilot. Today a wrapped key can never be rewritten (trigger) and the server loads one master key, so rotation needs a small later slice: two keys in the environment (new + old), an admin-login function allowed to re-wrap the row (one row per company, files untouched), one log line. Build it with A11 or at the first paying customer, whichever comes first.
3. **No separate DB role: accepted, pilot and after.** What a caller can obtain is the wrapped key, useless without the master key, which never enters the database; the table has no `app_user` privilege and forced RLS; the key functions are run only by the file route. A second login would add a pool and a secret for no gain while one process holds both. §3 "read only by the file service role" is replaced by this.
4. **Photos and PDFs plain on disk: later, not before the pilot,** on two conditions: disk encryption at deploy (D-2 layer 1, A11) and the backup copy stays encrypted (built). **But new sensitive kinds are born encrypted:** `0065` inbox files use `aesgcm-v1` from the first row (IDs, payslips, bank papers arrive there). Bills and generated PDFs (kind `document`): encrypt on upload + one pass over the old files = one slice after the pilot starts, before the first paying customer.
5. **Quota: accepted** (1 GiB counts Drive only; Drive outside the daily byte caps), with F4. Known and accepted: an upload never attached to a document still counts; freed by the purge slice.
6. **Backup: accepted as built.** A11 must add, and the pilot gate checks: a nightly database dump (encrypted), both moved to the box at another provider, an alert when the export ends with a code other than 0 or `missing > 0`, and one full drill (database + one file) on a second machine, written in the deploy notes. The manifest carries the wrapped keys, so files come back with the master key alone; names and folders need the dump.
7. **docx / xlsx by ZIP list: accepted.** The server never opens a file, non-image types leave as attachment + `nosniff`, macro parts and embedded programs are refused by name. Not seen: external links, DDE formulas, OLE objects under an innocent name, CSV formulas. Accepted until public share links exist; that day the scanner question (D-3) comes back.
8. **Later list: nothing blocks the pilot beyond F1-F4.** Bin purge: after the pilot starts, with the accountant's keeping period (D-6); until then the bin only hides, so tell the pilot users it frees no space. Tag archive: later. Chatter `RecordType` `drive_document` in the contract: later (W5 draws the document chatter as a stub). `drive.manage` can grant its own role access: accepted, as the reference does; only owner and admin hold it and every rights change writes a `rights` line the owner reads. Later, small: show that log on DO-11 and notify the owner.

### Merge order and clashes with A3 money

- Trial merge of the two branches (in memory, nothing committed): conflicts only in `STATUS.md`, `db/README.md`, `api/test/health.test.ts` (the pin becomes `0075_bill_without_file`). No function, trigger, policy or permission is restated by both; A3 does not touch `register_file`, `files_select`, `chatter_require` or the permission list.
- **One real clash, in A3 as it stands (d04c351):** `0074` does `DROP CONSTRAINT client_events_kind_check` **without `IF EXISTS`, then adds the list back** without the Drive kinds. After `0064` the drop fails (no such constraint) and the migration stops; with `IF EXISTS` alone the list would then refuse every Drive write. A3 must: `DROP CONSTRAINT IF EXISTS`, add **no** list, and put its five kinds in the `db/README.md` table. Then either order works.
- **Order:** D1 first (after F1-F4), then A3; the reviewer of the second one pastes one Postgres 16 run from an empty database to `0075` and the full suites.

### Web brief W5 — Drive screens (dev-builder; web lane, after D1 is merged)

- **Goal:** the Drive as the reference "Documents" app. Live: DO-00 menus (Configuration: Espaces de travail, Étiquettes), DO-01 kanban + workspace panel + dark inspector, DO-02 list, DO-10 / DO-11 / DO-12 workspaces (tabs Étiquettes, Droits d'accès, Description), DO-20 tags, DO-90 "Délai de suppression" shown read-only (30 days). Stubs: DO-21, DO-22, DO-23, the rest of DO-90, favourites, activities, "Demander", URL documents, the document chatter. Mosaid: M-DO-30 storage meter, M-DO-31 "Pièces de la société" (filters `expiring` / `expired`; green / orange / red from `expiryState`). D3 "Documents N" + paperclip (`drive.record_documents`) follows as W12b.
- **Before any screen:** the cataloguer captures the three gaps (inspector with a selection, preview, upload dialog; Ali signs in). No capture = draw nothing by guess; mark the gap.
- **Ops (names have one dot, not the plan's spelling):** `drive_folders.list | get | save | move | archive | set_access`, `drive_documents.list | aggregate | get | create | new_version | rename | set_details | move | set_tags | link | unlink | lock | trash | restore`, `drive_versions.list | restore`, `drive_tags.list | save | save_category`, `drive_events.list` (audit.view: owner tab only), `drive.usage`, `drive.record_documents`. Upload = `POST /v1/files?id=<new uuid>&kind=drive` (raw body, 25 MB), then `create` / `new_version` with a client event id; the same ids on retry.
- **Rules:** (1) **never fetch a file to draw a card**: each `GET /v1/files/:id` decrypts the file and writes a download line. Cards and list rows show the type icon in the thumbnail zone (declared gap V-DO-1, until server thumbnails exist); the picture or PDF is fetched only when the user opens the preview. (2) Buttons follow `canWrite` / `canManage` from `drive_documents.get` and the permission codes; 404 = gone from view, 403 = read only, 409 `quota_exceeded` / `document_linked` / `invalid_transition` each get their own plain sentence. (3) Read-only company (trial ended): upload and edits hidden, download works. (4) Files that are not an image or a PDF: download only, never shown in the page. (5) Workspace panel counters from `drive_documents.aggregate`; "Corbeille" = filter `trashed`. (6) No new library; drag-and-drop to move may use `@dnd-kit/core` (decision 4), ask before the install.
- **Done when:** vitest + e2e on the real API: upload -> tag -> move -> new version -> restore version -> bin -> restore; a role without the folder right sees neither card nor file (404); the RH folder is hidden from the ventes role; the meter equals `drive.usage`; gates 1-3 on DO-01, DO-02, DO-10, DO-11. Report: Done · Tested · Failed · Left · Your call.

### For Ali

- Nothing to pay now. Before real papers go in: the master key in its two places (decision 3), the backup box chosen (A11), one restore drill seen.
- Your calls: Drive daily limits 300 files per person / 1 000 per company (F4)? RH folder closed by default to everyone without the HR right (F2)?
10. **Drive RH folder closed by default (2026-11-18):** only the owner and people with HR rights see it — **the Checker included is kept out** (today the Checker template holds `employees.view`, so D1's F2 rule alone lets it in). Fix in the next Drive API step: either a default access rule on the RH system root (owner + rh roles) or drop `employees.view` from the Checker template if no Checker task needs it — builder checks which Checker checks read employee data and picks the narrower fix; test that the Checker can't see RH.
11. **Owner approving his own bill without a file: allowed, flagged** (on screen: "auto-approuvé · sans pièce scannée"). `app._owner_may_self_approve()` stays true.
12. **Pilot targets three kinds of company (2026-11-18):** construction (with aménagement / fit-out; it is the Marchés publics company), manufacturing (workshops), distributors / wholesalers. §7 rewritten: common base + one gate per kind, API lane in two tracks, wholesale layer in `2026-11-18-plan-wholesale.md`, next free migration `0097`. `0070` / `0071` public and private from day one; pointage by the site chief's roll call; the chief may add a day labourer on the spot (construction plan, decisions 2–4).

## Verdict PJ1 (Fable, 2026-11-18) — Projets server half

Read: `feature/projets-api` (b26e406, cface69, 185ebb6, 9c5de5f; base f822fae): `0066` in full, `api/src/registry/projects.ts` in full, the contract ops, the shared-list diff, the test titles and the hand-checked case; `0023` (close / reopen), `0025` (posted guard), `0079` (`assign_cost_lot`). **Nothing was run by me**: this verdict is a read plus three mechanical checks (below); the builder's pasted runs and the Sonnet security read stand for the tests.

Mechanical checks done: (a) `app.project_actuals` in `0066` = the `0034` body + the timesheet block only (diff: 7 lines added, none changed); `app.chatter_require` = the `0064` body + `project_task`; `app._chatter_table` = the `0045` body + `project_task`; the two posted-row triggers = the `0026` / `0035` argument lists + `cost_kind`. (b) No migration `0074`–`0079` restates any of these, so the run from an empty database keeps them. (c) Trial merge in memory with the tip `9a72315`: clean, no conflict. Hand-checked case re-done by hand: 12000 + 3000 + 467 = 15467; 70000 + 15467 = 85467; margin 385733 = 7715 bp. Correct.

**Verdict: FIX FIRST (two small fixes inside `0066` and its tests, then merge without a second Fable verdict; Sonnet re-reads F1 and F2).** Both are cheap today and dear tomorrow: once `0066` is merged the file is frozen and each fix means restating a long function in a later file. The core is sound: one cost engine, labour = step taps + validated lines with the cost copied on the line, the column not granted, validated lines frozen for every role, positions given by the server under one lock per project, every write behind its code, company wall on every path.

### Fix before merge

- **F1 — the journal loses events at a page boundary.** `app.project_journal` pages on `(at, item_id)` with `at` in microseconds; the API answers `at` through a JS date (milliseconds) and the next page sends that value back. Every event of the same millisecond that sorts after the last one shown is skipped. All rows written in one transaction share `now()`, so the day a won tender creates its 60 tasks in one go (A7 / A8) the journal drops the rest of the batch. The API test passes today only because its events are milliseconds apart. Fix in the function: one `date_trunc('milliseconds', at)` used for the value returned, the ORDER BY and the `<` comparison. Test (db + api): five tasks created in one transaction, `limit 2`, three pages -> every item once, none missing.
- **F2 — closing a project with draft timesheet lines: refused.** (Builder doubt 3.) Today the close passes and the drafts can no longer be validated: the job's labour is understated and nothing says so. `close_project` already refuses an open run for the same reason. Restate `app.close_project` once in `0066` (the `0023` body + `OR EXISTS (draft line of the project)` -> `project_not_closable`). `cancel_project` is **not** changed (a cancelled job keeps its drafts; they stay deletable). `timesheet_log_once` takes the project's share lock before it writes, so a line and a close cannot cross. Tests: close with a draft -> `project_not_closable`; validate or delete it -> close passes; the existing "closed project: no validation of a draft" case is rebuilt on a cancelled project.
- Same pass, comment only: `app.timesheet_line_cost` says "NULL for a line the caller cannot see"; the function checks `costs.view` only. No hole (`costs.view` requires `wages.view`, and no op calls it outside the line list), but the comment must say what the code does.

### Rulings on the builder's doubts

1. **`app.assign_cost_lot` and `timesheet_line`: restated in `0086` (C8), nowhere else.** `0086` already owns "costs by lot", adds `attendance` to the `source` check and is the only construction file allowed to restate `app.project_actuals` (from the `0066` body). It adds the `timesheet_line` branch (a line of that project). **Not a blocker for PJ1 or for the workshop gate**; it sits inside the construction gate with C8, where it already was. Add one line to the C8 brief.
2. **Flipping a stage's "closed" flag does not touch the tasks already in it: accepted.** The flag acts when a card moves. A flip that closed or reopened N tasks at once would write N audit lines and change states nobody looked at. Counts and filters read the task's state, never the stage. W8 says it in the stage dialog.
3. **Block the close**: F2.
4. **Shared tests: both accepted.** 120 s on the API role matrix (about 270 ops per role, same as the db matrix). "reorder" out of the read pattern: checked, `stock.reorder` is listed in `read-ops.ts` and the gate tests `isRead(name) || READ`, so it is still treated as a read and `task_stages.reorder` as a write.
5. **Three extra ops: accepted.** `projects.accept` (the only way to freeze the budget from the web; wraps the existing function, same code `projects.manage`), `projects.cost_lines` (`costs.view`; the Bilan needs the lines to set a kind), `projects.set_cost_kind` (decision 7; `projects.assign_run` as `assign_cost_to_project`; the posted-row guard lets `cost_kind` through and nothing else new). Also accepted: `project_task_tag_links`, and the three codes added to `web/src/apps/permissions.ts` (a pinned list, as C1 did).
6. **`project_task` in the contract's chatter `RecordType`: deferred to W8, accepted.** The database side is live and tested; W8's first commit adds the value and its label.

### Accepted, written down

- Every office member reads every project's tasks, stages and minutes (§4: "as projects"). The C1 site wall covers the chantier rows, not projects or tasks, so a site chief can read the board of another site through the API. See "For Ali".
- A holder of `timesheets.approve` can validate his own lines (owner, admin, production). Accepted for the pilot: it is an internal cost, not pay. Pointage (C2a) has its own sign + validate.
- The hourly cost is copied when the line is written. An employee with no hourly cost gives lines worth 0, frozen at validation. W8 flags them (below).
- `expense_categories.cost_kind` has its column and grant but no op: the kind is set line by line for now. A small op when the expense settings screen is touched.
- `timesheet_update` locks the line before the project (the header says project first). Worst case: a three-way cross with a close and a validate, ended by Postgres with an error; the user retries. Not worth a restate.
- Existing companies: only the owner holds the three new codes until he ticks them (rule of `0012`).

### Merge order and C2a (pointage, `feature/pointage-api`, `0080`)

- **PJ1 first**: fix pass F1 + F2 -> Sonnet re-read -> merge into `feature/plan-4b-web`. Trial merge with `9a72315` is clean today.
- **C2a second.** Its branch has no commit yet and is cut from `9a72315` (without `0066`). No function, trigger or policy is touched by both: C2a restates `app.save_employee`, PJ1 does not; PJ1 restates `project_actuals`, `chatter_require`, `_chatter_table`, `close_project`, C2a must not. Conflicts will be in the list files only: `db/src/permissions.ts`, `web/src/apps/permissions.ts`, `api/test/read-ops.ts`, the `BODIES` of `setup-ops.test.ts`, the pinned counts, the audit / sensitive lists, `db/README.md`, `STATUS.md`.
- Rules for C2a's last commit: rebase on the tip that holds PJ1 first; pins = 55 + its own codes, last migration `0080_site_attendance`; if `0080` gives `attendance_sheet` a chatter, it restates `chatter_require` / `_chatter_table` **from the `0066` body**; no row in `timesheet_lines` (that is `0086`). Its Postgres 16 run from an empty database is the first full run with `0066` + `0080` and must include the Projets suites.

### Web brief W8 — Projets screens (dev-builder; web lane, after PJ1 is merged)

Two slices, same branch family, QA after each. `@dnd-kit/core` may be installed (Ali's decision 4); nothing else.

- **Before any screen:** `project_task` added to the contract `RecordType` + label (ruling 6). The cataloguer captures the board of **one** project by stage (catalogue gap of PR-21; Ali signs in). No capture = draw nothing by guess; mark the gap.
- **W8a (PJ2) — projects, tasks, drag.** Live: PR-00 menus, PR-01 / PR-02 kanban + list, PR-10 form (Description, Paramètres, our lifecycle statusbar: Accepter / Clôturer / Annuler / Rouvrir), PR-11 create dialog, PR-20 all tasks, PR-21 board with drag, PR-23 calendar, PR-30 / PR-31 task form (Description, Sous-tâches, chatter), PR-40 analysis, PR-50 tags. Stubs: PR-22, PR-52, PR-90, favourite star, "Lancer", share buttons. The kanban drag is built once as a shared component (CRM and the tender pipeline reuse it).
  - Ops: `projects.list | aggregate | get | create | update | set_health | accept | close | cancel | reopen`, `project_tags.list | save`, `task_stages.list | save | reorder`, `tasks.list | aggregate | calendar | get | create | update | set_stage | set_state | assign | archive`.
  - Rules: (1) a drag sends `tasks.set_stage { taskId, stageId, afterTaskId }` and then **re-reads the column(s)**: positions come from the server, the web never computes them; a refusal puts the card back and says why. (2) Buttons follow `canManage` / `canClose` / `canManageTasks` / `canEdit`; a closed or cancelled project is read-only (`project_closed`). (3) `project_not_closable` = one plain sentence: a fabrication is still open or hours are waiting to be validated, with a link to "À valider" for that project. (4) Stage dialog: "Étape de clôture" applies to cards moved from now on (ruling 2). (5) Avatars = employee faces; customer name may be null (no `partners.view`): show nothing, not an error. (6) Creates carry a client event id, the same id on retry.
- **W8b (PJ3) — timesheets, Bilan, journal.** Live: the "Feuilles de temps" tab of the task form, FT-02 / FT-10 lines + line form, FT-03 "À valider" as a list (tick several -> `timesheets.validate`), FT-20 per employee, M-PR-60 Bilan tab, the Journal tab, M-PR-61 smart buttons (counts from `projects.get`; a null count = button hidden). Later: FT-01, FT-21, FT-90.
  - Ops: `timesheets.list | aggregate | log | update | delete_draft | validate`, `projects.sheet | cost_lines | set_cost_kind | journal`.
  - Rules: (1) the Bilan and Journal tabs do not exist in the page for a role without `costs.view` / `projects.manage` (not hidden by style: not rendered, not fetched). (2) All figures come from `projects.sheet`; the web adds nothing up, it only formats centimes. (3) `labourCentimes` null = no column; `0` on a line = orange flag "coût horaire non renseigné" in "À valider" (cost viewers only). (4) `overlapsSteps` = a visible warning on the line, not a block. (5) A validated line shows a lock and no edit; 409 `immutable_row` has its sentence. (6) Hours typed as h:mm, sent as minutes; no future day. (7) Journal: next page = `before` of the last item; amounts shown only when not null.
  - **Done when:** vitest + e2e on the real API: create project -> accept -> task -> drag across stages (and a failed drag goes back) -> log three lines -> validate -> the Bilan equals `projects.sheet` to the centime -> close refused with a draft, passes after; role run: owner sees the Bilan, admin and production do not (no request sent), ventes has no Journal; gates 1-3 on PR-01, PR-10, PR-11, PR-30 / 31. Report: Done · Tested · Failed · Left · Your call.

### For Ali

- Nothing to pay. One library to install with W8 (`@dnd-kit/core`, free), already agreed.
- Your calls: (1) A job cannot be closed while hours wait for validation (F2) — OK? (2) Should a site chief see the task boards of other sites? Today yes (as project names already are). If no, the wall goes on tasks in `0086`. (3) The workshop chief (production role) validates hours, his own included — OK for the pilot?

13. **Projets close with hours waiting (Ali, 2026-11-18): Option A — block.** "Clôturer le projet" is refused (`project_not_closable`, "Des heures attendent encore la validation.") while draft timesheet lines exist; validate or delete them first. (Built in the PJ1 fix pass, F2.)
14. **Projets (Ali, 2026-11-18) — keep current behaviour:** (a) a timesheet line keeps the wage copied when it was written (like Odoo), not the wage at validation; (b) a site chief sees other sites' task boards; (c) the production role validates hours, its own included, for the pilot.
15. **Lawyer and accountant are not gates (Ali, 2026-11-18):** "forget, we can do it" — Ali handles the legal and accounting checks himself. They no longer block the pilot or any build step and are not raised again as waiting items. The "[Verify]" notes stay in the plans as reference only; the safe defaults stay (AI connectors and drafts off until the owner turns them on with PIN).
16. **RH folder (Ali, 2026-11-18): finance loses it too.** RH with no folder rule needs `employees.edit` (owner, admin, rh) — not `employees.view`; the Checker and finance are out. The Checker reads a worker's ID photo only through that worker's waiting identity check (`text.check`). Built in the RH-folder fix, before CW2 and the first real ID photo.

## Verdict MP1 (Fable, 2026-11-18) — Marchés publics, win half (server)

Read: `feature/tenders-api` (a07a911, 1a23ecd, 3e67579, b033899; base dcd9167): `0068` (header, tables, policies, grants, totals, price lines, go / check / filed / won, folder, the three restated functions), `0100`, the registry guards, the contract op list, the shared-list diff, the test titles; `0028` (`app._line_amounts`), `0080` on `feature/pointage-api` (ce6a0f4), Verdict C2a. **Nothing was run by me**; the builder's figures in STATUS.md stand for the tests (PG16 from empty: db 939 / 941, api 402 / 402).

Mechanical checks done: (a) `app.chatter_require` in `0068` = the `0066` body + the `tender` and `guarantee` branches (6 lines added, none changed); `app._chatter_table` = the `0066` body + two cases; `app.drive_level` = the `0064` body with the RH test rewritten as "root key" + one `marches` rule (same behaviour for RH). (b) `0080` restates none of these three; it restates `app.decide_text_check` (from `0076`) and re-adds the `text_checks` subject CHECK **without** the tender subjects. (c) Pins: this branch 58 codes / last `0100`; C2a 57 / `0080`; A3d 55 / `0099`. (d) Ali's real file (`OFPPT-14-2026/DAO/AE - DH.docx`): the acte d'engagement asks "Montant total hors T.V.A. · Taux de la TVA · Montant de la T.V.A. · Montant total T.V.A. comprise"; its price schedule is priced "Prix unitaire en DH hors taxe". (e) Morocco is on UTC+0 since 2026-09-20 (tzdata 2026c, IANA); **this PC's Node carries tzdata 2025c and still prints +01 for December 2026.**

**Verdict: FIX FIRST (five fixes inside `0068` / `0100`, the contract op and their tests; then Sonnet re-reads F1–F5 and it merges; no second Fable verdict).** The core is sound: every table behind `tenders.view` + company wall, no direct write grant, cost column not granted and never in the Checker's snapshot, the filing gate refuses on papers / lines / caution / check / deadline, restatements are clean.

### Fix before merge

- **F1 — VAT on the total, not per line (ruling 1).** `app.tender_totals`, the default amount of `app.tender_mark_won` and the Checker's snapshot use **one** function (`app.tender_amounts(tender)`), with this exact rule:
  - line HT = `round(quantity × unit price in centimes)`, numeric, half away from zero (unchanged, `app._line_amounts`);
  - per **lot** and per **VAT rate**: VAT = `round(Σ line HT × rate_bp / 10000)`, half away from zero; lot VAT = sum over its rates; lot TTC = lot HT + lot VAT;
  - tender figure = sum of the lot figures (one lot = one acte d'engagement); lines without a lot form one group.
  - The line's own `vat_centimes` / `ttc_centimes` stay stored (the engine's columns) but are **never summed** and never shown as the bid amount. The totals answer adds `vatByRate [{ rateBp, htCentimes, vatCentimes }]` per lot.
  - **Tenders are HT only:** `prices_include_vat` leaves the create input; the column stays with `CHECK (NOT prices_include_vat)`; the TTC branch of `price_from_estimate` is deleted. The snapshot carries each line's HT (not TTC) and the per-lot HT / VAT / TTC.
  - Hand-checked test: 7 lines of 1 × 10.12 DH at 20 % -> HT 70.84, VAT **14.17** (per line it would be 14.14), TTC 85.01. A two-rate lot (20 % and 10 %) with its two VAT amounts. The TTC-tender test becomes "TTC refused".
- **F2 — a bid lot with no price line passes the gate today.** `app._tender_lines_ready` counts lines over the whole tender. Rule: when the tender has lots, every bid lot has at least one price line and all are priced, and no price line is left without a lot; without lots, as today. Else `tender_not_ready`. Test: two bid lots, lines on one only -> refused.
- **F3 — one person can type a bid, ask the check, approve it himself and file it** (the admin template holds `tenders.manage`, `tenders.submit` and `text.check`). Same hole as C2a fix 1. `0100` restates `app.decide_text_check` **from the `0080` body** + one branch: subject `tender_bid` / `guarantee` / `company_qualification` and `requested_by` = the caller -> `forbidden_role`, except the owner under `app._owner_may_self_approve()`. It lives in `0100` because `0080` runs between `0068` and `0100` on an empty database. Tests: the admin who asked is refused, the Checker passes, the owner passes; the bill and worker guard suites stay green and untouched.
- **F4 — the caution is approved by the Checker before filing (Ali, 2026-11-18).** `app.tender_mark_submitted`: for every caution asked (the tender's, and each bid lot's), the ACTIVE provisoire that holds it must have `app._check_state('guarantee', g.id, g.rev) = 'approved'` — the guarantee's **current** revision, so an amount, bank or reference change after the tick re-opens it. Else `check_required` (same code as the bid check; the web tells the two apart from `guarantees.list` `checkState`). Order in the function: papers, lines, caution active (`tender_not_ready`), then the bid check, then the caution checks. F3 covers it: whoever asked the caution check cannot tick it. Tests: active but never asked -> `check_required`; waiting -> `check_required`; approved then the amount edited -> `check_required` again; approved at the current revision -> filed; a lot not bid needs none.
- **F5 — recording a filing after the deadline (security read, point 2): allowed, never silent.** Today `p_submitted_at <= deadline` passes with no trace even when now is past the deadline. The real case is honest and common (filed on the portal at 09:50, typed in the afternoon), so it is not refused. Rule: when now > the deadline, `mark_submitted` needs (a) an explicit filing time <= the deadline, (b) a **note** of 10 to 500 characters (why it is typed late), (c) the **portal receipt** document — all three, else `deadline_passed`. It stores `submitted_late_entry = true` and `submitted_note` on the tender (two new columns; `submitted_at` = the stated time, `updated_at` and the audit row = the real time and user), and posts a system line in the tender's chatter "Dépôt saisi après la date limite" with the note. Fresh PIN as for any filing. Before the deadline nothing changes and the note is optional. Contract: the op takes the filing time as **Casablanca wall-clock text** `submittedAtLocal` (`YYYY-MM-DDTHH:MM`, read by `app._casablanca_ts`; null = now), not an ISO instant, plus `note`; `tenders.get` answers `submittedLateEntry` and `submittedNote`. Tests: after the deadline with null time -> `deadline_passed`; with a time but no note, or no receipt -> `deadline_passed`; all three -> filed, flag true, one chatter line; a stated time after the deadline or in the future -> refused as today.
- Same pass, small: the registry comment on `tender_lines.price_from_estimate` says a custom role with both codes passes; the guard is `owner`. Keep the guard, fix the comment. Add the test "2026-12-15T10:00 Casablanca = 10:00 UTC" (Postgres 16; on PGlite skip it with the reason printed if its tz data is older).

### Rulings

1. **VAT rule for Marchés: on the total HT per lot and per rate (F1). It is the rule for the whole Marchés chain; Ventes (quotes, orders, invoices) keep per-line rounding, unchanged.** Why: the buyer's papers are built that way (acte d'engagement: one HT total, one rate, one VAT amount, one TTC); a buyer's spreadsheet that shows VAT per line does not round it, so its sum equals VAT on the total; the commission re-does the sums and the price schedule wins over the acte d'engagement, so our total must be the buyer's to the centime. **Later:** the contract freezes the per-lot HT / VAT / TTC of the won bid (MP3a). A décompte is cumulative: HT to date = Σ round(quantity to date × unit price), VAT on that HT per rate, and **this period = to date minus the previous décompte, for HT, VAT and TTC each**. The invoice of a décompte takes those three period figures as given; it does not recompute VAT (a recomputation can differ by one centime). How the invoice engine takes them is ruled at MP3b on the real contract's décomptes; the reconciliation test decides.
2. **Rights: confirmed.** Go / no-go = `tenders.submit`, no PIN (it files nothing); "Marquer déposé" = `tenders.submit` + fresh PIN. Ventes = view + manage (prepares, cannot decide or file, never a cost). `price_from_estimate` = owner only. Bids are HT — not a default, the only mode (F1). Accepted, written down: the admin template holds `tenders.submit` without seeing the cost, so an admin can say "go" blind; the owner unticks the code if he wants the call for himself.
3. **Merge order: C2a (`0080`) -> MP1 (`0068` + `0100`) -> RH-folder fix -> the rest. A3d (`0099`) is free on either side of MP1** (it touches none of the functions below).
   - C2a **must** be first: `0080` re-adds the subject CHECK without the tender subjects (on a database that already ran `0100` it would cut them off), and F3 restates the `0080` body.
   - MP1's last commit after the rebase: pins **60 codes**, last migration `0100_tender_check_subjects`; `contract/src/ops/partners.ts` keeps **one** exported `CheckSubjectType` with nine values (`company_legal`, `customer`, `supplier`, `invoice`, `supplier_invoice`, `worker_identity`, `tender_bid`, `guarantee`, `company_qualification`), used at both places, C2a's comment kept; Postgres 16 from an empty database with the Projets, pointage and tender suites.
   - **Restatement chain from here:** `chatter_require` / `_chatter_table`: `0066` -> `0068`. `drive_level`: `0064` -> `0068`. `decide_text_check`: `0076` -> `0080` -> `0100`. Subject CHECK: `0075` -> `0080` -> `0100`. Whoever restates one of them next starts from the last body named here **and puts it in a file numbered above that file** (the `0100` pattern). This binds the lower numbers not built yet: CRM `0067` and the construction files `0081`–`0086` may not carry a chatter, Drive or check restate in their own file; `0070` / `0071` add their subjects and record types from the `0100` / `0068` bodies.
   - **RH-folder fix (decision 16) = `0101`, cut after MP1 is merged**: the `0068` body of `drive_level` with `employees.view` -> `employees.edit` on the RH root, the `marches` rule kept, a test for each root. Built before MP1 it would be undone by `0068`.
4. **Chatter `RecordType` `tender` / `guarantee` deferred to the web: accepted** (as PJ1 ruling 6); first commit of W10. **`tenders.pdf` = its own small API step "MP1b", right after the merge, beside W10a; needed for the construction gate, not for W10 to start.** Content: per lot, the lines (no., designation, unit, quantity, unit price HT, total HT) and the foot Total HT / TVA per rate / Total TTC from `app.tender_amounts`; `tenders.view`; never a cost; marked "Document de travail — non déposé", no number. Amounts in words are not in it (see "For Ali").
5. **Casablanca time: OK, with two conditions.** `0068` uses the zone name everywhere and no fixed offset (checked). (a) The web never converts: it sends typed wall-clock text (deadlines, and the filing time of F5), prints the server's text and takes the J-n chip from the server. (b) The server's Postgres must carry tz data 2026c or later; the deploy check (A11) runs `SELECT '2026-12-15 10:00'::timestamp AT TIME ZONE 'Africa/Casablanca' = '2026-12-15 10:00+00'` and refuses to start on false. **Not checked by me:** which tz data PGlite and the Postgres 16 image carry. With old data the deadline is taken one hour too early (the safe side), and the shown hour moves when the data is updated.

### Accepted, written down

- `tender_mark_won` / `mark_lost` / `cancel` need `tenders.manage` only (ventes records the result). No PIN: nothing is filed and the contract (MP3a) has its own gate.
- The papers state is computed, not stored: a paper that expires between the check and the filing turns the gate red by itself.
- The portal link is stored and never fetched; MI1 owns the fetch and its review stop.
- A guarantee's bank fees are project expenses (decision 7), not on the guarantee.
- A late-typed filing (F5) rests on the person's word plus the portal receipt; Mosaid does not read the receipt. The flag and the chatter line make it visible to the owner.

### Web brief W10 — Marchés, win half (dev-builder; web lane, after MP1 is merged)

Three slices, QA after each. No new library; the board uses the shared drag component of W8.

- **First commit:** `tender` and `guarantee` in the contract `RecordType` + labels; French labels for the three check subjects.
- **W10a — tenders.** M-MP-00 menus (live: Appels d'offres, Cautions, Échéances, Configuration; stubs: Marchés, Décomptes, Paiements, Analyse), M-MP-01 board by stage, M-MP-02 list, create dialog (portal link pasted), M-MP-10 form (statusbar; tabs Résumé · Lots · Dossier · Bordereau des prix · Résultat; smart buttons Documents · Caution; chatter), M-MP-11 lost dialog, lines pasted from a spreadsheet (`tender_lines.import`: preview, all or nothing).
  - Ops: `tenders.list | aggregate | get | create | update | set_stage | decide_go | request_check | mark_submitted | mark_won | mark_lost | cancel`, `tender_lots.save | delete`, `tender_requirements.list | save | delete | attach | apply_template`, `tender_lines.list | save | delete | import | price_from_estimate`, `public_buyers.list | set`.
  - Rules: (1) drag only between Repéré / Étude / Préparation (`tenders.set_stage`, then re-read); Déposé, Gagné, Perdu are reached by their buttons, a refused drop goes back with its sentence. (2) Card: buyer, object, estimate in big digits, J-n chip (colour and number from the server), papers ring, caution, activity clock. (3) Hours are typed and shown as Casablanca wall-clock text; no JS date maths (ruling 5). (4) Bordereau: lines show HT only; the foot per lot is Total HT / TVA x % / Total TTC from `totals`; the web adds nothing up. (5) Cost column, margin and "Prix depuis l'estimation" are not rendered and not fetched without `canSeeCosts`. (6) Buttons follow `canManage` / `canSubmit`; "Marquer déposé" opens the PIN dialog; before it, the form shows a "prêt à déposer ?" list from the reads — papers, lines, lot without line, caution active, **caution vérifiée** (F4), bid vérifié — so `tender_not_ready` / `check_required` never arrive as a bare error; `deadline_passed` and the self-approval refusal each have a sentence. (7) After the deadline the dialog becomes "Dépôt déjà fait sur le portail ?": filing time, note and receipt all required (F5); a late-typed filing shows a visible mark on the form and the card. (8) An edit after approval shows "vérification à refaire" (bid and caution alike). (9) A filed or closed tender is read-only. (10) Creates carry a client event id.
- **W10b — check, cautions, calendar, vault.** M-MP-12 check view (file left, lines right; no cost), M-MP-40 guarantees list / board / form with "Argent bloqué en banque" on top and "Demander la vérification" on an active caution, M-MP-03 Échéances (`tenders.calendar`), "Pièces à renouveler" (`vault.expiring`, green / orange / red, link to Drive M-DO-31), M-MP-90 configuration (paper templates with the "à vérifier" mark, qualifications). Ops: `guarantees.*`, `company_qualifications.*`, `tender_templates.list | save`, `tenders.calendar`, `vault.expiring`. Because of F4 the caution form and its check are needed to file at all: W10a's e2e may set the caution up through the API until W10b lands.
- **W10c — Avis publiés (after A9 / MI1 is merged):** M-MP-05 list, M-MP-06 notice sheet, "Suivre" -> a tender, J-n chip everywhere. Until then the menu entry is a stub.
- **Done when:** vitest + e2e on the real API: create -> lots -> papers (one expiring before the deadline = orange, refused) -> lines pasted -> check asked by ventes, approved by the Checker -> go by the owner -> caution active, its check approved by the Checker -> filed with PIN -> won; a second tender lost -> caution "à libérer" + its activity; a third typed after its deadline with note + receipt -> filed and marked. Role run: ventes has no Go / Déposé button and sends no cost request; the Checker reads and approves, edits nothing; achats has no tile. Totals on screen = `tender_lines.list` to the centime (the 14.17 case). Our own baselines at both sizes for M-MP-01, 02, 10, 12, 40. Report: Done · Tested · Failed · Left · Your call.

### For Ali

- Nothing to pay, nothing to install.
- Decided by you today and built in the fix pass: the Checker approves the caution before filing (F4).
- Your calls: (1) The printed bordereau shows amounts in figures only. The acte d'engagement also wants them in words; writing French amounts in words by machine is a small extra step with its own checked cases — wanted for the pilot? (2) An admin can say "go" on a tender without seeing the cost. Keep, or owner only? (3) The person who asks for the check of a bid or a caution cannot approve it himself, except the owner (F3) — OK? (4) A filing typed after the deadline is accepted with a reason and the portal receipt, and is marked (F5) — OK, or refuse it outright?
17. **Late filing (Ali, 2026-11-18): accepted with a note + the portal receipt** (Verdict MP1 F5: stated time ≤ deadline, note 10–500 chars, receipt file, flagged `submitted_late_entry`, chatter line). Still open: (a) amounts in words on the bordereau, (b) admin "go" without costs, (c) requester can't approve own check (owner excepted) — defaults recommended: yes / keep admin / yes.
18. **Way of working (Ali, 2026-11-18):** as many agents as useful per screen in parallel (own folder/worktree each); a Fable 5.2 agent is the orchestrator consulted ONLY when an agent is stuck (blocker, disputed call, fix failed twice) — routine review stops are Sonnet only (security/QA on money, stock, security, personal data stays).
19. **"No-reading" screens (Ali, 2026-11-18): "do not do this literally, just make it simple."** Block 4 (owner home, worker shop floor, face login, picture/speaker layer) becomes simple, clean screens in the same Odoo look — big clear buttons, icon + short word, product photos where useful, few choices per screen. No separate no-letters design system, no mandatory voice layer, no "no-letters test".

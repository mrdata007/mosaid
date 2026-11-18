# Construction (BTP) layer — design and build order

*Date: 2026-11-18 · Author: Fable (architect) · Status: **proposed, waiting for Ali** · Nothing was built or run for this plan; code, migrations and catalogue were read only. Legal points were looked up on public pages today; each one says how far it was checked.*

Ali's request: "I want you to also add for construction companies."

## For Ali — 10 lines

1. **No new engine.** A building site ("chantier") is a **project** with an address, lots, a team and a site store. Everything else hangs on pieces already planned: Projets, the décomptes engine of Marchés, Drive, the inbox, Achats, Inventaire, Employés.
2. **Private clients are billed like the State is:** situations de travaux, retenue de garantie, avance, PV de réception use the **same tables and the same calculation** as public décomptes. To get this for almost nothing, two migrations that are **not built yet** (`0070`, `0071`) must be written for "public or private" from day one. That is the one urgent decision in this plan.
3. **Pointage:** each morning the site chief opens the site phone, taps the faces that are present, signs with his PIN. Day labourers are added on the spot (face photo + ID card photo). The office approves before pay. A worker without a CNSS number shows in red.
4. **CNSS:** the CNSS's own site says salaries of employees must be declared every month on Damancom and that an inspection costs 100 % of the unpaid contribution per worker. I found **no official page with a special rule for day labourers**. Mosaid counts days and prepares the list for the accountant; it computes no contribution and files nothing.
5. **Machines:** owned or rented, where each one is today, hours, fuel (litres per hour = theft alarm), repairs and papers with expiry dates.
6. **Materials:** each site gets its own store. A delivery straight to the site is received there; bulk materials (sand, cement, concrete) can be counted as used on arrival.
7. **Subcontractors:** their contract, their situations, the retenue we keep on them, and their papers (attestation fiscale, CNSS, insurance) with expiry. Paying one whose tax certificate is older than 6 months raises a warning (VAT withholding rule, see §3).
8. **Site diary:** photos, notes and incidents per day from the phone, later by WhatsApp. One PDF "journal de chantier" per month.
9. **Cost now: zero.** No new service, no new library. Later: site photos fill the Drive (about 150 MB per site per month, my estimate), so the storage quota becomes a price-list question.
10. **Pilot:** I recommend the pilot's tender company **is** a construction company (works-first already means that), with only the site core (chantier, pointage, diary) added to the pilot gate. Your call (§9).

---

## 1. What exists today (checked in the repo, 2026-11-18)

| Need | Exists | Where |
|---|---|---|
| Project with frozen budget, real costs (materials at CMUP, labour from step taps, "other" from supplier-bill lines without item + confirmed expenses), `project_id` on stock moves, runs, bill lines, expenses | yes | `db/migrations/0009_projects.sql`, `0023_project_lifecycle.sql`, `0034_expenses_and_vat_summary.sql` (`app.project_actuals`, `app.assign_cost_to_project`) |
| Budget lines by kind `material` / `labour` / `overhead` / `other` | yes, no lot | `0009` (`app.budget_line_kind`) |
| Tasks, timesheets, cost by kind, `projects.journal` | **planned, not built** | PJ1, reserved `0066` |
| Contracts, attachements, décomptes, holdbacks, guarantees, receptions | **planned, not built** | MP3a `0070`, MP3b `0071` |
| Employees: name, face photo (required), hourly cost, optional login | yes | `0007_production.sql`, `0039_people_and_setup.sql` (`app.save_employee`, `app.list_employee_faces`) |
| Attendance, day rate, ID / CNSS number on the employee | **no** | — |
| Stock locations, kinds `warehouse` / `vehicle` / `damaged`; receipts carry a location; transfer, scrap | yes | `0005_catalog.sql`, `0025_purchasing.sql`, `0054_stock_events.sql` |
| Site location, location tied to a project | **no** | — |
| Quote lines: free text allowed, quantity must be > 0, **no section line, no price number** | yes | `0028_sales_documents.sql` (`quote_lines`) |
| Drive: folders, versions, papers with `doc_type` + `expires_on`, encrypted | built (`0063`, `0064`) | `api/src/registry/drive.ts` |
| Inbox (upload, then WhatsApp) | **planned, not built** | `0065`, `0072` |
| Machines, maintenance, rental, site diary, subcontracts, qualification certificate | **no** | — |
| Catalogue of screens to copy | Projet (PR-), Feuilles de temps (FT-), Planning (PL-, incl. PL-30 "Matériels"), Présences (E-50 list, E-51 Gantt, E-52 analyse; kiosk menu seen, **not opened**), Inventaire (I-), Achats (A-) | `replica/odoo-catalogue/*.md` |
| Catalogue of **Maintenance** and **Location** | **not in the catalogue** (the scope list has 32 apps, neither is one of them) | `replica/odoo-catalogue/SCOPE.md` |
| Migrations | built to `0077`; `0062`, `0065`–`0073` reserved and not built; **next free `0078`** | `db/migrations/`, `STATUS.md` |

## 2. Decisions

**C-1. A chantier is a project.** One extra table holds what a site adds (address, lots, team, store). The project number, lifecycle, frozen budget, Bilan tab, chatter, Drive folder and journal are the project's. A public works contract's project is a chantier too, so the run half of Marchés and the private sites share every screen.

**C-2. One contract engine for public clients, private clients and (later) subcontractors.** `0070` / `0071` are not built. Three changes to their design, all cheap today and expensive after they merge:
- the table is named **`contracts`** (not `public_contracts`), with `client_kind` (`public` | `private`) and `direction` (`sale` = we do the works; `purchase` = a subcontractor does them for us). `0070` accepts `sale` only; `0085` opens `purchase`. The ops are already named `contracts.*`, `attachements.*`, `decomptes.*`: nothing to rename there. The chatter key stays `public_contract` (merged in `0063`; it is an internal key, the label comes from the kind).
- default term sets: "Travaux — CCAG-T 2016" stays for public works. **Private ships empty**: no legal text sets a private retenue or guarantee period (see §3), so every value is typed from the signed contract and ticked by the Checker, and the form refuses to go on until they are filled.
- for `private`: the payment-delay clock of décret 2-16-344 and the State-interest estimate are off; a plain due date from the contract's payment days is kept. Labels change with the kind ("Situation n° 3" instead of "Décompte n° 3"; "Client / architecte" instead of "Maître d'ouvrage"). Same form, same function `app.decompte_compute`.

**C-3. Labour on site enters the cost by the timesheet path, never by a third path.** A validated pointage day writes one timesheet line (`source = attendance`) for that worker, day and chantier; PJ1's rule (labour = step taps + validated timesheet lines) stays the only rule. Until PJ1 exists, pointage works without touching any cost figure (slice C2a), and the bridge comes after (C8).

**C-4. Lots are a tag on costs, not new columns on money tables.** `project_lots` + one side table that says "this cost line belongs to lot X". Stock moves are immutable and the bill / expense functions are long; none is restated. Costs by lot = the same sources as `app.project_actuals`, grouped; the lots plus "non affecté" must equal the project total to the centime (test).

**C-5. Site store = a stock location of a new kind `site`, tied to the project.** Depot -> site is a transfer (no cost to the project). Leaving the site store with the project on the move is the cost, at CMUP, as today. Per site store, one mode:
- `suivi`: materials stay in the site store until someone declares them used (steel, tiles, fittings);
- `direct`: a receipt into this store posts the receipt **and** the use in the same transaction (sand, gravel, cement, ready-mix). Recommended default for a small company. A count at the site corrects it.
Left-overs go back to the depot by a transfer at the end.

**C-6. Pointage = roll call by the site chief, on an enrolled site phone.** The chief logs in with face + PIN (existing login), taps each face: présent / demi-journée / absent, optional hours and overtime, then signs the sheet with his PIN. Workers have no login and no PIN, so "face" is attribution, not proof. Brakes against invented workers: a new day labourer needs a face photo and an ID card photo taken on the spot; the office approves every sheet; the owner sees head-count per site per day against the diary photos. **No face recognition** (that is biometric data; CNDP, lawyer). A self-service kiosk (worker taps his own face, then a short PIN; the reference has a "Mode kiosque") is a later option, after the face-login slice L2.

**C-7. Mosaid counts days; it does not do payroll here.** Output of pointage: per worker and month, days and half-days per site, overtime, gross at the day rate, and the list "worked without a CNSS number". Contributions, IR and the Damancom file belong to the payroll phase (dated rate tables, accountant checks), as the design doc already says (§6.8).

**C-8. Machine cost charged to a site = real money only.** Rental bills, fuel and repairs are bills / expenses assigned to the project (existing mechanism); the system proposes the chantier where the machine stood that day. An internal hourly rate for owned machines is **shown** ("valeur d'usage") but not added to the cost, or fuel and repairs would be counted twice. Renting **in** is a purchase with dates; the reference's "Location" app rents **out**, so it is not the model here.

**C-9. BTP quote = the existing quote, plus sections, price numbers and métrés.** A private quote is a numbered document sent to a client, so it stays in `quotes` (unlike a bid, which has its own lines table, plan-new-apps §6.2). One shared table of measurement lines serves quote lines, bid lines and attachement lines; the quantity is computed on the server. An accepted quote becomes a private contract with a frozen price schedule (`contracts.create_from_quote`, mirror of `create_from_tender`).

**C-10. Subcontract = a contract with `direction = purchase`.** Their situation: "their figure" vs "ours, approved". The bill is a normal supplier bill (existing engine, Checker, PIN). What we keep back is a holdback on the payable. Built last: it is the mirror of MP3b and should not grow MP3b's money review.

**C-11. Qualification / classification certificate = structured rows, not only a scanned paper.** One certificate lists several sectors and classes. Table `company_qualifications` next to the Drive paper. The tender checklist line "certificat de qualification et de classification" is ready only if the paper is valid on the submission day; whether the class is enough is shown side by side with the notice's text and ticked by the Checker (the notice text is free text; no automatic "you qualify").

**C-12. Rules that do not change:** screens are view definitions on the existing engines; writes only through registry ops; owner-only numbers behind `costs.view` / `wages.view`; money and stock writes keep PIN + Checker; French strings through the catalogue; company data out of git (real contracts, pay sheets, ID photos stay in `C:\dev\erp-data\…`); no figure of law in code.

## 3. Rules looked up today — what is checked and what is not

**Read on the official page (CNSS, pages carry no date):**
- Declaring employees through DAMANCOM is mandatory, every month. A late declaration found by an inspection costs an "astreinte" of 100 % of the contribution due for each worker put in order. https://www.cnss.ma/fr/content/d%C3%A9claration-de-vos-salari%C3%A9s
- Papers the CNSS gives an employer: attestation d'affiliation; **attestation pour soumissionner aux marchés publics** (only for companies in order with declarations and payments); attestation d'affiliation et de masse salariale déclarée (four years); attestation de salariés déclarés (twelve months, names, days); attestation de déclaration du salarié (per worker: number, period, days). No validity period is written on the page. A checking portal exists: https://cnss.ma/portail_attestation/ · https://www.cnss.ma/fr/content/vos-attestations

**Seen only as a search extract of cnss.ma (page text not opened) — [Verify]:** employees are to be declared "quelle que soit la durée passée" in the company; contributions and declaration due the 10th of each month. https://www.cnss.ma/fr/faq-page

**Secondary sources only (accounting and payroll firms, press) — [Verify with the accountant before any figure is shown]:**
- VAT withheld at source (CGI art. 117, in force 1 July 2024): a VAT-registered client withholds **100 % of the VAT** from a supplier of "biens d'équipement et travaux" who gives no attestation de régularité fiscale less than six months old (art. 117-IV); the State and public bodies withhold 75 % on listed services in every case. The source does not define "travaux" nor say whether subcontracted building works are inside. It matters twice: when we pay a subcontractor, and when a private client pays us. https://upsilon-consulting.com/retenue-source-tva-maroc/ · https://blog.avocats.deloitte.fr/maroc-principales-dispositions-de-la-loi-de-finances-pour-2024/
- CNSS rates 2026 (one firm's table), registration deadline for a new worker (sources disagree: 8 days after hiring vs before the first pay). https://upsilon-consulting.com/cotisations-cnss-maroc-2026/ · https://humantal.ma/blog/sanctions-penalites-cnss-maroc
- Work accidents (loi 18-12): insurance compulsory for every employer; the worker tells the employer within 48 h; the employer's own deadline is **5 days in two sources and 48 h in two others**. https://medias24.com/2015/01/29/nouvelle-loi-sur-les-accidents-de-travail-ce-qui-a-change/ · https://clicpaie.ma/blogs/accident-travail-maroc/
- Qualification and classification of BTP companies: décret n° 2-94-223 (1994), table of sectors and classes replaced by an arrêté in 2014, applies to contracts above a threshold, reform under discussion. **The certificate's validity period was not found.** https://faolex.fao.org/docs/pdf/mor160413.pdf · https://ecoactu.ma/sqc-des-entreprises-btp/ (the ministry's summary PDF could not be read here: https://www.lebrief.ma/wp-content/uploads/2020/06/systeme-de-qualification-et-de-classification-des-entreprises-BTP.pdf)
- Private works: the period between provisional and final acceptance is not set by law for private contracts (only by the CCAG-T for public ones); the builder's ten-year liability is DOC art. 769 and cannot be waived (a university thesis, not the text). https://www.memoireonline.com/01/14/8642/m_Responsabilite-civile-et-assurance-des-constructeurs-au-Maroc-Limites-et-carences-de-la-legislati22.html

**Not verified at all (some from memory, none checked today):** any special CNSS regime, minimum duration or flat rate for day labourers or for BTP; the cap of days declared per month; SMIG for BTP day pay; IR on occasional workers; work card and pay register duties; usual private retenue (people quote 10 % per situation or the 7 % cap copied from the CCAG-T — contract practice, not law); loi 69-21 on payment delays between companies; invoice and VAT on an advance; compulsory site insurance (tous risques chantier, décennale); the subcontracting rule of décret 2-22-431 (share allowed, notice to the buyer; the article was not found); CNDP view on ID photos, worker faces and site photos.

**Consequence for the design:** nothing above is a constant in code. Private terms are typed per contract. Pointage produces counts, not contributions. The withholding rule is a **warning with the source's wording and "voir le comptable"**, not a computed amount, until the accountant confirms the scope. The qualification row holds what is printed on the certificate, including its own end date.

## 4. Data model and migrations

Numbers follow the current maximum (`0077`). The reserved list of plan-new-apps §2 / §7 is extended, not moved.

| No. | File | Slice | Review |
|---|---|---|---|
| 0078 | `construction_enum_values` (chatter types `site_log`, `attendance_sheet`, `site_request`, `equipment`, `maintenance_request`; location kind `site`) | C1 | normal |
| 0079 | `chantiers` | C1 | **REVIEW STOP** (new row rule: a site chief sees only his sites; stock location tied to a project) |
| 0080 | `site_attendance` | C2a | **REVIEW STOP** (personal data, day rate behind `wages.view`, shop-phone writes) |
| 0081 | `site_logs` | C3 | normal + security read of the file path |
| 0082 | `equipment` | C4 | normal |
| 0083 | `btp_estimates` | C5 | **REVIEW STOP** (quote engine, owner-only cost column) |
| 0084 | `private_contract_extras` | C6 | **REVIEW STOP (money)** |
| 0085 | `subcontracts` | C7 | **REVIEW STOP (money)** |
| 0086 | `construction_cost_bridges` (pointage -> timesheet lines; costs by lot) | C8 | **REVIEW STOP** (changes an owner-only cost figure; hand-checked case) |

**Next free after this plan: `0087`.** *(Update, same day: the wholesale plan reserves `0087`–`0096`, so the next free is `0097`; and `0083` will take a new number when it is cut, because `0089` price lists touches the same quote lines first — plan-new-apps §2 / §7.)* Changes to migrations reserved by other plans and not built yet (no new number): `0068` gains `company_qualifications` (C-11); `0070` / `0071` take the three changes of C-2; `0066` keeps `timesheet_lines.source` as a checked text so `0086` can add `attendance`; `0065` keeps the inbox class list extensible (`site_photo`, `site_note` come with `0081`). If MP1 is already cut when this is read, `company_qualifications` moves into `0079`.

**`0079_chantiers`**
- `chantiers` (project id = primary key, company, address, city, region, latitude / longitude null, client contact text, architect / bureau d'études / bureau de contrôle as text, site chief employee null, site location id null, planned start / end (the project budget's dates stay the frozen ones), progress mode `bordereau` | `lots`, safety officer text null, archived).
- `project_lots` (id, company, project, no., name, position, planned amount centimes null — `costs.view`, progress bp null, progress typed by / at). Seed list offered at creation, editable: Terrassement · Gros œuvre · Étanchéité · Menuiserie · Électricité · Plomberie · Revêtements · Peinture · VRD.
- `project_cost_lots` (company, source `stock_movement` | `supplier_invoice_line` | `expense` | `timesheet_line`, source id, lot) — one lot per cost row; written by `chantiers.assign_lot`; never touches the cost row.
- `project_budget_lines.lot_id` null (allowed only before the freeze; the frozen trigger is not loosened here).
- `chantier_members` (project, user, role `chef` | `conducteur` | `magasinier` | `lecture`) — the row rule below reads it.
- `locations.project_id` null + `site_mode` `suivi` | `direct` (only for kind `site`; at most one site location per project).
- `site_requests` (id, company, project, asked by, needed on, status `demande` | `commande` | `transfere` | `refuse`, purchase order null, note, client event id) + lines (item null, text, photo, quantity, unit).
- Functions: `app.create_chantier(project, …)` (makes the site location and the Drive folder `Chantiers / <year> / <n°>` with sub-folders 1 Contrat · 2 Plans · 3 Situations · 4 Sous-traitants · 5 Journal et photos · 6 Réception), `app.can_see_site(project)`, `app.chantier_progress(project)` (physical: from attachement quantities × contract prices when a price schedule exists, else the lots' typed progress weighted by planned amount; financial: last approved situation ÷ current contract amount; both null-safe when contracts are not built yet).
- **Row rule:** projects stay readable by every member as today. The **site** tables (and, later, logs, pointage, requests) are readable by owners, holders of `sites.view_all`, and members of that chantier. A site chief never reads prices, costs or day rates.

**`0080_site_attendance`**
- `employees` gains: `worker_kind` (`permanent` | `journalier` | `tacheron`), `trade` (text from a company list: maçon, coffreur, ferrailleur, manœuvre, conducteur d'engin…), `pay_basis` (`mois` | `jour` | `heure` | `tache`), `day_rate_centimes` (not granted; `wages.view`), `id_number` (CIN), `cnss_number`, `cnss_state` (`a_immatriculer` | `immatricule`), `hired_on`, `left_on`, `id_document_id` (Drive, RH folder). `app.save_employee` restated: these keys need `employees.edit`; the day rate needs `wages.edit`.
- `worker_proposals` (a new face added on site: photo, ID photo, spoken or typed name, trade, proposed by, status) — the office turns it into an employee; name / CIN / CNSS number are a Checker text subject `worker_identity`.
- `attendance_sheets` (id, company, project, work date, status `brouillon` | `signe` | `valide` | `rejete`, signed by / at (PIN step-up), validated by / at, head-count, proof photo null, client event id; unique per project and day).
- `attendance_days` (sheet, employee, state `present` | `demi` | `absent`, minutes null, overtime minutes, lot null, note; one row per employee and day **across all sites** unless both are half-days: a worker cannot be present full-day on two sites).
- Immutable once `valide`; a correction is a new row that reverses (as stock corrections do).
- Read functions: `app.attendance_month(year, month)` (per worker: days, half-days, overtime, sites; gross only with `wages.view`), `app.workers_without_cnss(year, month)`.
- No cost figure changes in this file.

**`0081_site_logs`**
- `site_logs` (id, company, project, log date unique per project, weather `soleil` | `pluie` | `vent` | `chaleur` | `gel`, work stopped yes / no + reason `intemperies` | `ordre_client` | `manque_materiaux` | `panne` | `autre`, summary text, head-count read from the day's sheet, status `ouvert` | `signe`, signed by / at).
- `site_log_entries` (log, kind `photo` | `note` | `vocal` | `incident` | `visite` | `livraison` | `securite`, file id null, text, lot null, task null, taken at device time + server time, author, source `web` | `whatsapp` | `upload`; incident fields: person employee null, severity `leger` | `arret` | `grave`, declared to insurer on null).
- A signed log takes no edit; later entries are addenda with their own time.
- Files: kind `drive`, born encrypted, filed in the chantier's folder "5 Journal et photos / <month>" (D-8 of plan-new-apps). Photos are shrunk in the browser before upload (canvas, no library); WhatsApp shrinks its own.
- Inbox: classes `site_photo` and `site_note`. Routing by sender: one chantier in `chantier_members` -> filed there; several -> the caption's site number, else the item waits under "À classer". No AI call for these classes in v1.
- Safety, kept cheap: the entry kinds `securite` (three picture ticks: casques, chaussures, garde-corps) and `incident`; an incident creates an activity "déclarer à l'assureur" for the office with **no computed deadline** (sources disagree, §3); the work-accident policy is a company paper with expiry in the Drive.

**`0082_equipment`**
- `equipment` (id, company, name, photo, kind `engin` | `vehicule` | `outillage` | `coffrage_echafaudage`, ownership `propre` | `loue` | `leasing`, plate / serial, rental supplier null, rental rate centimes + per `heure` | `jour` | `mois` (`purchase_prices.view`), internal rate centimes per hour (`costs.view`), meter `heures` | `km` | none, current project null, state `disponible` | `sur_chantier` | `en_panne` | `rendu`, active).
- `equipment_assignments` (equipment, project, from, to null) — where it stood, day by day; current project is derived.
- `equipment_logs` (equipment, project, day, hours or km, meter reading null, operator employee null, fuel litres null, expense id null, note, client event id).
- `maintenance_requests` (equipment, kind `panne` | `preventif`, due on / due at meter, stage `nouveau` | `en_cours` | `fait` | `annule`, done on, expense or bill line id null, note).
- `expenses.equipment_id` null + `fuel_litres` null (set at confirmation; the restated part of `app.confirm_expense` is the builder's to size — if it is more than a few lines, a side table `expense_equipment` instead).
- Papers with expiry (assurance, visite technique, contrôle réglementaire, contrat de location) = Drive documents linked to the equipment.
- Read: `app.equipment_usage(project, from, to)` (hours, litres, litres per hour, real money assigned, "valeur d'usage" behind `costs.view`).

**`0083_btp_estimates`**
- `quote_lines.kind` (`ligne` | `section` | `note`; quantity and price checks apply to `ligne` only) + `price_no` text. The quote functions and PDF learn the two kinds; totals unchanged for existing quotes (existing suite green, untouched).
- `measure_lines` (owner type `quote_line` | `tender_price_line` | `attachement_line`, owner id, position, label, count, length, width, height, coefficient, result computed) + `app.measured_qty(owner)`; a line with measures takes its quantity from them, never typed.
- `work_items` — the company's price library ("bibliothèque d'ouvrages": code, designation, unit, usual sale price, lot) + `work_item_parts` (kind `materiau` | `main_oeuvre` | `materiel` | `sous_traitance` | `frais`, item null, minutes or quantity, amount) = the "sous-détail de prix". Cost per unit computed from today's CMUP and rates, `costs.view` only. It feeds the **same** owner-only cost column of quote and bid lines and the same budget freeze; it is a price list, not a cost engine.
- `contracts.create_from_quote` (needs `0070`): accepted quote -> private contract, price schedule frozen from the quote lines, project + chantier made, budget lines by lot from the parts.

**`0084_private_contract_extras`** (needs `0070`, `0071`)
- `contract_advances` (contract, amount, asked on, invoice id null, repayment rule: bp of each situation or between two progress thresholds). `contracts.invoice_advance` uses the existing invoice engine (PIN, Checker). How an advance is invoiced and taxed: **accountant first** (§10).
- `reception_reserves` (reception, text, photo, lot null, subcontract null, due on, lifted on, lifted proof photo).
- Budget lines added by an **approved** avenant: insert-only, carrying the avenant's id; the initial lines stay frozen. This loosens the frozen-budget trigger by one case: hand-checked test.

**`0085_subcontracts`** (needs `0070`, `0071`)
- `suppliers.is_subcontractor`; `contracts.direction` accepts `purchase` (counterparty = supplier, optional parent contract + lot); situations in that direction: "their figure" / "ours approved"; `payable_holdbacks` (supplier bill, kind, amount, expected release, released by payment null); supplier aging learns holdbacks (existing aging suite green with none).
- Papers per subcontractor with expiry = Drive documents linked to the supplier: attestation de régularité fiscale, attestation CNSS, registre de commerce, assurance, contrat signé.
- `app.subcontractor_paper_state(supplier, on date)` -> used by the payment form's warning and by the list "papiers à renouveler".
- Rights: `purchases.view` to read, `subcontracts.manage` to write; cost of a subcontract is a purchase price, never shown to the site chief.

**`0086_construction_cost_bridges`** (needs `0066`)
- Validating a sheet writes timesheet lines (`source = attendance`, minutes from the day state: company setting "minutes d'une journée", hourly cost copied from the day rate ÷ that setting). One line per attendance day (unique), reversed with it. PJ1's overlap flag (same worker, same day, a step tap) applies.
- `app.project_actuals_by_lot(project)` and budget vs real per lot for the Bilan tab.

**`0068` amendment — `company_qualifications`** (company, sector code + label, qualification code + label, class, certificate number, issued on, expires on, Drive document; Checker subject `company_qualification`). Read by the tender checklist and by the AI profile of `0073` (one source for "what we are qualified for").

## 5. Ops

`chantiers.list | aggregate | get | create | update | set_members | progress`, `project_lots.list | save | set_progress`, `chantiers.assign_lot`, `site_requests.list | get | draft | decide | to_purchase_order | to_transfer`, `site_stock.use` (wraps the existing stock move with the project; `stock.post`, PIN as today) and `site_stock.count`.
`workers.propose | proposals | accept | reject`, `attendance.sheet_get | sheet_save | sheet_sign | sheet_validate | sheet_reject | list | month | without_cnss | export` (CSV for the accountant, `wages.view`).
`site_logs.list | get | add_entry | sign | calendar | pdf`, `site_photos.list` (by chantier, lot, day).
`equipment.list | aggregate | get | save | assign | log | usage`, `maintenance.list | get | save | set_stage | calendar`.
`quotes.*` unchanged in name (lines accept `kind`, `priceNo`, `measures`), `work_items.list | get | save | price`, `contracts.create_from_quote`.
`contracts.invoice_advance`, `receptions.reserves_save | reserve_lift`.
`subcontracts.list | get | create | update_terms`, their situations through `decomptes.*` with the direction, `subcontractors.papers`, `payables.holdbacks`.
`company_qualifications.list | save`.

## 6. Permissions

| Code | Lets you | Shop / site phone |
|---|---|---|
| `sites.view` | open Chantiers, see the sites you are a member of | no |
| `sites.view_all` | see every site | no |
| `sites.manage` | create / edit sites, lots, members | no |
| `site_logs.write` | add diary entries, sign the day | yes (entries only) |
| `attendance.draft` | fill and sign the roll call, propose a worker | yes (with the chief's PIN to sign) |
| `attendance.approve` | validate / reject sheets (needs `employees.view`) | no |
| `site_requests.draft` | ask for materials | yes |
| `equipment.view` / `equipment.manage` / `equipment.log` | see / edit machines / log hours and fuel | log: yes |
| `subcontracts.manage` | write subcontracts (needs `purchases.manage`) | no |

Existing codes keep their meaning: `wages.view` (day rates, gross), `costs.view` (budget, cost by lot, margins, internal machine rate), `purchase_prices.view` (rental rates), `contracts.*`, `sales.post` + PIN (invoice from a situation or an advance), `stock.post` (site store moves), `text.check`.
New template role **Chef de chantier**: own login (face + PIN), `sites.view`, `site_logs.write`, `attendance.draft`, `site_requests.draft`, `equipment.log`, `purchases.draft`, `expenses.draft`, `stock.view_movements`. No price, no cost, no pay. Office: + `attendance.approve`, `sites.manage`, `equipment.manage`. Checker: reads sites and papers, approves text; **no** day rates.

**Who confirms what**

| Step | Machine check | Checker (text) | Owner / PIN |
|---|---|---|---|
| New worker from the site | face + ID photo present; not a duplicate ID number | name, CIN, CNSS number against the ID photo | day rate (`wages.edit`) |
| Roll call | one sheet per site and day; no worker full-day on two sites | — | chief signs with PIN; office validates |
| Private contract terms | every rate filled; cap ≥ rate | every rate and period against the signed contract | — |
| Situation (ours / client's) | cumulative ≥ previous; retenue cap | client's or architect's figures against the signed situation | — |
| Invoice from a situation, advance invoice | invoice = period works; customer checked | first invoice per customer (existing) | `sales.post` + PIN |
| Subcontractor situation | cumulative ≥ previous; ≤ subcontract amount + avenants | their paper against our approved quantities | bill confirm + payment as today |
| Paying a subcontractor | papers state computed | — | warning shown; payment PIN as today |
| Site store use, count | stock rules as today | — | `stock.post`; `direct` mode posts with the receipt |
| Qualification certificate | dates in order | sector, class, number, end date against the certificate | — |

## 7. Screens

Copied screens keep their catalogue id; Mosaid-only screens are "M-". App tile **Chantiers** (Mosaid-only), shown when the company turns on the construction pack (one company setting; workshops never see it).

| Id | Screen | Build |
|---|---|---|
| M-CH-00 | Menus: Chantiers · Pointage · Journal · Matériel · Sous-traitants · Demandes · Analyse · Configuration | |
| PR-01 / PR-02 | Chantiers kanban and list = the Projet screens filtered to sites; card adds city, progress bar (physical vs budget used), head-count today, last photo | copy + M- fields (gaps line) |
| PR-10 + M-CH-10 | Chantier form = project form with tabs **Chantier** (address, team, lots with progress), **Contrat** (the contract form M-MP-21 with private labels), **Bilan** (M-PR-60, by lot), **Journal**, **Pointage**, **Matériel**, **Stock du chantier**, **Sous-traitants**, **Documents**; smart buttons Devis · Situations · Factures · Reste à encaisser · Photos | |
| PR-20 / PR-21 / PR-23 | Tasks of the site (list, board with drag, calendar) | copy (PJ2) |
| E-50 / E-51 / E-52 | Pointage list grouped by worker, day Gantt (stub: no Gantt engine), analyse (pivot / graph) | copy; **cataloguer first: kiosk screen** (menu seen, never opened) |
| M-CH-20 | **Feuille de pointage**: grid of faces for one site and day, three states per face in colour, "＋ nouveau journalier" (two photos), Signer (PIN) | phone width first |
| M-CH-21 | Sheets to validate (office): pattern of FT-03 "À valider" | |
| M-CH-22 | **État du mois**: per worker days / half-days / overtime / sites, red chip "sans n° CNSS", export | gross column `wages.view` |
| E-10 | Employee form: new group "Chantier" (type, métier, base de paie, CIN, n° CNSS) | copy + fields; day rate in the existing wage block |
| M-CH-30 | **Journal du jour**: big camera button, weather taps, stop reason, entries timeline; Signer | phone width first |
| M-CH-31 | Journal calendar (existing calendar grid) and photo wall by day / lot | |
| M-CH-32 | Journal PDF (month) | server PDF, as quotes |
| M-CH-40 | Demandes de matériaux: list / form, buttons Commander (-> A-03 with the site as delivery place) · Transférer (-> I-11) | |
| I-11, I-41 | Transfer depot -> site; stock by location shows site stores | copy (Inventaire lane) |
| A-03 | Purchase order: "Livrer à" lists site stores | copy |
| PL-30 + M-EQ-10 | Matériel list / kanban (PL-30 columns as the base) and form: papers, where it is, hours, fuel, repairs | M- (see note) |
| M-EQ-11 | Saisie du jour for a machine (hours, litres) on the site phone | phone width first |
| M-EQ-20 | Entretien: board by stage, calendar | M- (see note) |
| M-EQ-30 | Analyse: hours and litres per hour per machine and site | pivot / graph |
| V quote form + M-BT-10 | Devis BTP: sections, n° de prix, **métré** dialog per line, cost column owner-only | copy of the Ventes quote form (the reference has "Ajouter une section / une note") + M- dialog |
| M-BT-20 | Bibliothèque d'ouvrages: list, form with sous-détail | |
| M-MP-21 / 30 / 31 | Contract, attachement, situation forms with private labels | same components as Marchés |
| M-CH-50 | PV de réception with réserves (photo, lot, levée) | |
| M-ST-10 | Sous-traitants: list (papers ring green / orange / red), subcontract form, their situations, retenues gardées | |
| M-DO-31 | Pièces de la société: + qualification rows and expiry | existing Mosaid Drive view |

**Note on Maintenance and Location.** The reference has both apps, but neither is in our catalogue, so M-EQ screens are drawn in the same look from PL-30 and the kanban / calendar patterns, with our own baselines. If Ali wants a true copy of Maintenance, the cataloguer captures it first on the trial account (installing an app there = Ali's OK). "Location" is not copied (C-8).

## 8. Tests (acceptance), review stops, slices

**Tests written first, by hand:**
- Private situation: six situations with a typed retenue and cap, one avenant moving the cap, an advance repaid between two thresholds; totals to the centime; the public cases of plan-new-apps §6.8 still pass through the same function.
- Pointage bridge: three workers, two sites, a half-day, one reversal -> timesheet lines and project labour to the centime; `project_actuals` unchanged for a project without pointage.
- Costs by lot: lots + "non affecté" = project total, with a moved tag.
- `direct` site store: receipt of 10 m³ posts in and out at the receipt price, both moves in one transaction or none. What a later price correction on the bill does to the project cost is not known yet: the builder reads the existing revaluation (`0026`) first and the case is written from what it does.
- Subcontract: their four situations, retenue kept and released at final acceptance; payables aging with and without holdbacks.

**DB:** site row rule (a chief of site A reads nothing of site B: sheets, logs, photos, requests; owner and `sites.view_all` pass; company wall on every table); day rate and gross never returned without `wages.view`; budget, cost by lot and internal rate never without `costs.view`; the site phone can draft and never validate; signed log and validated sheet immutable for every role; duplicate ID number refused; worker on two sites the same day; one site location per project; location kind `site` cannot be the default warehouse; frozen budget accepts only avenant lines.
**API:** every op for every template role incl. Chef de chantier; replays (same client event id) on sheet save / sign, log entries, requests, equipment logs; read-only company (trial ended) can read, cannot sign; inbox item from a member of one site lands in that site's folder, from a stranger nowhere (fake transport, no network).
**Web:** e2e site day on phone width (roll call -> new day labourer -> sign -> diary photo -> request materials) and office day (validate sheet -> month list -> order from a request -> receive at the site); private run path (quote with métrés -> contract -> situation -> client's figures -> invoice with PIN -> retenue shown apart -> PV with réserves); gates 1-3 on the copied screens, our own baselines on every M- screen at both sizes.

**Review stops:** `0079` (row rule), `0080` (personal data, wages), `0083` (quote engine), `0084` / `0085` (money), `0086` (cost figure), and the amended `0070` / `0071` inside the Marchés stops. Builder and checker are different agents on each.

| Slice | What | Needs | Size |
|---|---|---|---|
| C0 | No code. Ali: one construction company lends a finished private contract with its situations, one month of pay sheets, one subcontract (outside git). Accountant / lawyer answers of §10 | — | — |
| C1 | `0078`, `0079`: chantier, lots, members, site store, requests | Drive (built) | M |
| C2a | `0080`: workers, roll call, validation, month list | C1 | M |
| C3 | `0081`: diary, photos, incidents; inbox classes when S1 exists | C1; S1 for the inbox part | M |
| C4 | `0082`: machines, logs, maintenance | C1 | M |
| C5 | `0083`: sections, métrés, library, contract from a quote | C1; `0070` for the last op | L |
| C6 | `0084`: advances, réserves, avenant budget | MP3a, MP3b (amended) | S |
| C7 | `0085`: subcontracts | MP3b | L |
| C8 | `0086`: cost bridges | PJ1, C1, C2a | S |
| CW1–CW6 | Web: chantier screens · pointage · journal · matériel · devis BTP · sous-traitants | the matching API slice; one web writer | M · M · M · M · M · M |

**Size of the layer: XL in total, but only C1 + C2a + C3 + C8 and CW1–CW3 (about one L) are the "site core".**

## 9. Where it fits in the two-lane order (plan-new-apps §7)

**Recommendation (Ali's call): the pilot's tender company is a construction company, and only the site core joins the pilot gate.** Reasons: Marchés is works-first, so that company already runs sites; the Bilan per marché (decision 7) is empty without site labour, and pointage is the only source of it; the core is cheap because the contract engine, Drive and Projets are being built anyway. Machines, BTP quotes with métrés, subcontracts and WhatsApp photos come after the pilot starts. Cost of saying yes: the pilot date moves later by about one L. Cost of saying no: the tender company's marché shows materials and purchases but no labour.

API lane (numbers continue plan-new-apps §7):

| # | Step | Migration | Waits on | Pilot gate |
|---|---|---|---|---|
| A14 | **C1 chantiers** | `0078`, `0079` | nothing (Drive is built); the writer slot of the lane | yes |
| A15 | **C2a pointage** | `0080` | A14 | yes |
| A7 / A8 | MP3a / MP3b **with the C-2 changes** | `0070`, `0071` | as before | yes (unchanged step, wider design) |
| A16 | **C3 diary** | `0081` | A14; inbox part after A5 (S1) | yes (upload path) |
| A17 | **C8 cost bridges** | `0086` | A4 (PJ1), A15 | yes |
| A18 | **C6 private extras** | `0084` | A8 | yes if the pilot company has a private contract running; else after |
| A19 | C4 machines | `0082` | A14 | after the pilot starts |
| A20 | C5 BTP quotes | `0083` | A14, A7 | after |
| A21 | C7 subcontracts | `0085` | A8 | after |

Web lane: **CW1 chantier screens** after W8 (Projets), **CW2 pointage + CW3 journal** after W12 (Employés) — all three before the pilot gate if Ali says yes; CW4–CW6 in W14 / W15.
Pilot gate, added line under "Tender company": chantier + pointage + diary by upload in use on one real site; one private contract's situations reconciled to the client's figures to the centime **if** the company has one.

### The two briefs to launch now (API lane; neither touches `web/`)

**Brief C1 — chantiers, server half** (dev-builder, Opus)
- **Goal:** §4 `0078_construction_enum_values` + `0079_chantiers`, the ops `chantiers.*`, `project_lots.*`, `chantiers.assign_lot`, `site_requests.*`, `site_stock.use | count`, the codes `sites.view | view_all | manage`, `site_requests.draft`, the template role Chef de chantier.
- **Branch:** `feature/chantiers-api`, own worktree, cut from the tip of `feature/plan-4b-web` (or from the open API branch if another writer holds the lane: the lead says which).
- **Files owned:** `db/migrations/0078_*.sql`, `0079_*.sql`, `db/test/chantiers-*.test.ts`, `contract/src/ops/sites.ts` (new) + its line in the contract index, `api/src/registry/sites.ts` (new) + its line in `api/src/registry/index.ts`, `api/test/chantiers-*.test.ts`, `db/src/permissions.ts`, the "last migration" pin, `db/README.md`. Nothing under `web/` (if a contract type forces a fixture, stop and say so).
- **Rules:** does **not** restate `app.project_actuals`, `app._post_stock_movement`, `app.save_employee` or any bill / expense function; does not add `customer_id` to `projects` (PJ1's); `app.chantier_progress` must answer without the contract tables; no install; no cost figure changes.
- **Done when (outputs pasted):** the DB and API lines of §8 that concern sites, lots, requests and the site store, on PGlite and Postgres 16; a run from an empty database to `0079`; earlier suites green and untouched; root typecheck clean.
- **Then:** Sonnet security read (row rule, site phone) + Fable verdict before merge. **Report:** Done · Tested · Failed · Left · Your call.

**Brief C2a — pointage, server half** (dev-builder, Opus; starts when C1 has its first green run, cut from C1's branch)
- **Goal:** §4 `0080_site_attendance`: worker fields, worker proposals, sheets, days, sign with PIN step-up, validate / reject / reverse, month list, "sans n° CNSS", CSV export; codes `attendance.draft | approve`; Checker subject `worker_identity`.
- **Files owned:** `db/migrations/0080_*.sql`, `db/test/attendance-*.test.ts`, `contract/src/ops/attendance.ts` + `api/src/registry/attendance.ts` (new), `api/test/attendance-*.test.ts`; the shared lines (indexes, permissions, pin, README) only in its last commit, after C1 is merged.
- **Rules:** restates `app.save_employee` once, adding keys only (existing employee suite green, untouched); day rate and gross behind `wages.view`, never sent to the site phone; ID photo goes to the Drive RH folder (encrypted), never kind `document`; **no timesheet line, no cost figure** (that is C8); no contribution is computed.
- **Done when:** the §8 lines on pointage, PGlite + Postgres 16, from an empty database to `0080`; a role matrix pasted (owner, office, Checker, chef, site phone).
- **Then:** Sonnet security read (personal data, wages, shop-phone writes) + Fable verdict. **Report:** Done · Tested · Failed · Left · Your call.

Not launched now, and why: C3 shares the file route with the inbox design (after C1); C5 / C6 / C7 need `0070` / `0071`; C8 needs PJ1. **Before A7 is cut, its brief must carry the C-2 changes.**

## 10. Risks, costs, For Ali

**Risks**
1. **Scope again.** The whole layer is XL. Brake: only the site core before the pilot.
2. **`0070` / `0071` built public-only.** Then private billing and subcontracts mean restating money functions after a money review. Brake: decide C-2 before A7 starts.
3. **Invented workers.** A roll call by one person can be padded. Brakes in C-6 are social, not technical. A kiosk with a worker PIN is stronger and costs a slice.
4. **No network on sites.** The web page needs a connection; offline drafts come with the phone app (after the pilot). Until then: the sheet is filled when the signal is back, the same day or the next (the device time and the server time are both kept), and a paper sheet stays the fallback.
5. **Personal data.** ID card photos, CNSS numbers, faces, site photos with people, optional GPS. Stored encrypted in the Drive RH folder (closed by default, decision 10). CNDP view needed before real workers are entered.
6. **Wrong legal figure.** Nearly everything in §3 is second-hand. Brake: typed per contract, Checker tick, warnings worded as "voir le comptable".
7. **`direct` store mode hides theft** (what is "used on arrival" is never counted). Brake: the count op and a monthly reminder; `suivi` for anything that walks.
8. **Photos eat the quota.** Shrinking in the browser is the only brake; the rest is a price-list decision.
9. **Double counting of labour** between pointage and step taps for a worker who does both the same day: flagged by PJ1's rule, not blocked.

**Costs:** build = zero in services, zero new libraries. Monthly, once deployed: more Drive space (photos). People: accountant and lawyer time for the checks below.

**Decide**
1. Is the pilot's tender company a construction company, with the site core in the pilot gate (recommended)? Which company?
2. `0070` / `0071` for public **and** private from day one (recommended)?
3. Pointage: roll call by the site chief now, worker kiosk later (recommended) — or kiosk from the start?
4. Day labourers: may the site chief add a new one on the spot (face + ID photo, office approves after), or only the office?
5. Site store default: "used on arrival" for bulk materials (recommended) or always tracked?
6. GPS position on the roll call and on photos: off (recommended until the lawyer answers) or on?
7. Machines: is a true copy of the reference's Maintenance app wanted (cataloguer + trial account), or our own screens in the same look (recommended)?
8. Subcontracts after the pilot starts (recommended) or before?
9. Construction pack as a paid option or in every plan?

**Legal / expert checks**
- Accountant: day labourers at the CNSS (from which day, registration deadline, days per month, any BTP rule); IR on them; SMIG for day pay; VAT withholding art. 117 on works and on subcontractors, and what a stale attestation costs us when a private client pays; how an advance is invoiced and taxed; how retenue kept on a subcontractor is booked; usual private retenue and guarantee period.
- Lawyer: CNDP (ID photos, faces, site photos, GPS, "pick your face" vs biometrics); work-accident insurance and the employer's declaration deadline (loi 18-12); compulsory site insurance; loi 69-21 payment delays on private works; subcontracting rule of décret 2-22-431.
- Tender officer or the ministry's page: validity period of the qualification and classification certificate, current table of sectors and classes.

**Provide when the slice comes:** one finished private contract with its situations, one month of real pay sheets, one subcontract with its situations, a qualification certificate (all outside git, `C:\dev\erp-data\…`).

## Sources (checked 2026-11-18)

Official pages read: https://www.cnss.ma/fr/content/d%C3%A9claration-de-vos-salari%C3%A9s · https://www.cnss.ma/fr/content/vos-attestations
Official, seen as a search extract only: https://www.cnss.ma/fr/faq-page
Secondary: https://upsilon-consulting.com/retenue-source-tva-maroc/ · https://blog.avocats.deloitte.fr/maroc-principales-dispositions-de-la-loi-de-finances-pour-2024/ · https://upsilon-consulting.com/cotisations-cnss-maroc-2026/ · https://upsilon-consulting.com/declaration-cnss-maroc/ · https://humantal.ma/blog/sanctions-penalites-cnss-maroc · https://medias24.com/2015/01/29/nouvelle-loi-sur-les-accidents-de-travail-ce-qui-a-change/ · https://clicpaie.ma/blogs/accident-travail-maroc/ · https://faolex.fao.org/docs/pdf/mor160413.pdf · https://ecoactu.ma/sqc-des-entreprises-btp/ · https://www.memoireonline.com/01/14/8642/m_Responsabilite-civile-et-assurance-des-constructeurs-au-Maroc-Limites-et-carences-de-la-legislati22.html
Could not be read: https://www.lebrief.ma/wp-content/uploads/2020/06/systeme-de-qualification-et-de-classification-des-entreprises-BTP.pdf (PDF text not extractable here) · https://newweb.ofppt.ma/sites/default/files/Decret_marches_publics_n_2_22_431_du_09_03_2023_Fr.pdf (not opened today)

Not verified, builder must check: whether `app.confirm_expense` can take two more keys without a long restate (`0082`); whether the quote PDF and the quote totals functions assume every line has a quantity (`0083`); whether `receipts` / `confirm_supplier_invoice` accept a non-default location from the op today (`direct` mode, `0079`); whether PJ1 lands `timesheet_lines.source` as a checked text or an enum (`0086`); the kiosk screen of Présences (never opened).

## Ali's decisions (2026-11-18)

1. **Pilot targets three kinds of company:** construction (including aménagement / fit-out), manufacturing (workshops), and distributors / wholesalers. Construction is the tender (Marchés publics) company. Pilot gate to be updated for all three.
2. **`0070` / `0071` contracts are public AND private from day one** (`contracts`, `client_kind`, `direction`).
3. **Pointage = roll call by the site chief** (face + PIN on a site phone); worker kiosk later.
4. **The site chief may add a day labourer on the spot** (face + ID photo); the office validates.
5. **Build order and pilot gate for the three kinds of company:** plan-new-apps §7 (rewritten 2026-11-18). The site core (C1, C2a, C3, C8) is inside the construction gate; C6 only if a private contract runs.

## Verdict C1 (2026-11-18, Fable — review stop `0079`)

Read: `feature/chantiers-api` 72b6c98..d563408 against base 54d6330 (migrations `0078`, `0079`, contract and registry `sites.ts`, the test lists). Run by me, PGlite only: `db/test/chantiers-rules.test.ts` + `permission-matrix.test.ts` = 50 / 50; `0079` together with PJ1's `0066` (taken from `feature/projets-api` 4066595) migrates in both orders (fresh: `0066` then `0079`; late: `0066` on a database already at `0079`), 55 codes, 13 templates. **Not run by me:** the full suites and Postgres 16 (builder's figures in STATUS.md: db 872 / 872, api 380 / 380). **Not seen:** the Sonnet security read the brief asks for; it must be done and clean before the merge.

**Verdict: SHIP after two small fixes** (both inside `0079`, which is frozen by its checksum once merged).

Fix first
1. **Achats template gets `sites.view` + `sites.view_all`** (`0079` insert, `TEMPLATE_ROLES` in `db/src/permissions.ts`, pins). Today a purchaser who is not a site member gets `not_found` on `site_requests.to_purchase_order`, so "order from a request" works for owner / admin only. The test "achats cannot see the request" moves to a role that holds `purchases.manage` without the site code.
2. **`app.site_request_to_po_once`: refuse a closed / cancelled project and an archived site (`project_closed`)**, as the draft does; `site_request_to_transfer_once` gets the archived check too. One test each.

Rulings on the builder's doubts
1. **`stock.view_movements` for the Chef: accepted.** It is the plan's own template (§6). Checked: the column grant of `0006` gives quantities and ids, never `value_centimes`; revaluation rows stay behind `purchase_prices.view`; `stock_levels`, `locations` and `projects` were already readable by every member, so the code adds history only. Site-scoped movements would mean a new policy on the hottest table: not for the pilot. Known issue: a chief sees quantities of other sites and of the depot.
2. **Direct mode: OK for the pilot**, as built (receipt price; both rows or none; tested). Two limits, written down: (a) a bill price different from the receipt goes to the item (or is only stored when the item has no stock left), never to the project, so the site's material cost = the order price. **C8 must add these differences to the project's cost, with a hand-checked case.** Use `direct` for materials that are not kept in the depot. (b) Cancelling a direct receipt needs `stock.reverse` of its `site_direct` row first (`stock.correct`: owner / admin). The web screen (CW1) does both steps behind one button for a holder of both rights; `app.cancel_receipt` is not restated now.
3. **`chantiers.assign_lot` with `sites.manage` only: accepted.** A tag holds ids, no amount; the amounts by lot stay behind `costs.view` (C8).
4. **Achats: yes**, see fix 1 (addresses, lots without amounts, members, requests; no money). **Chef de chantier role in every company: accepted in the database** (as `rep` and `driver` are). It is hidden in the roles screen with the Chantiers tile by the one "construction pack" company setting of §7, built with CW1. No sector setting in this slice.
5. **Left out — nothing needed before the merge.** Chatter for `site_request`: with `0081` (C3), restating `app.chatter_require` **from the `0066` body** (PJ1 restates it; two restatements from the `0064` body would drop one of them). Costs by lot and Bilan: C8, as planned. **Drive access per site: must be in the C3 brief** — today the Chantiers folders follow the plain Drive rules (the Chef template has no `drive.view`, so he reads no file at all, his own site's plans included; any `drive.view` holder reads every site's folders). Before the first diary photo: members read "2 Plans" and "5 Journal et photos" of their site only; "1 Contrat", "3 Situations", "4 Sous-traitants" stay office-only. Pinned counts: redone at each merge (below).

PJ1 (track M, `0066`) — clash and merge order
- **No database clash.** `0066` owns `app.project_actuals`, `app.chatter_require`, `app._chatter_table`, the `projects` columns and the bill-line / expense guards; `0079` touches none of them. `0079` owns `app.create_template_roles` and the template-key CHECK; `0066` touches neither. Template rows are disjoint (`0066`: admin + production; `0079`: admin + chef_chantier + achats). A project made by `chantiers.create` gets PJ1's three stages through its trigger; its customer is set afterwards with `projects.update`.
- **Text conflicts only**, in shared lists: `db/src/permissions.ts`, `contract/src/index.ts`, `api/src/registry/index.ts`, `api/test/read-ops.ts`, `api/test/setup-ops.test.ts`, the pinned tests (`groundwork`, `permission-matrix`, `permissions`, `roles`, `audit`, `admin-without-costs`, `health`), `db/README.md`, `STATUS.md`.
- **Order: C1 first (it is finished), then PJ1 rebases on the merged tip** and redoes the pins: 55 codes, 14 roles, last migration stays `0079_chantiers`. PJ1's final run from an empty database on Postgres 16 is then the first full run with `0066` before `0079`; it must include the chantiers suites. C2a is cut from the merged tip, not from the C1 branch.
- Rule for later: `0086` (C8) is the only construction file allowed to restate `app.project_actuals`, and it restates PJ1's version.

Costs: none. For Ali: nothing new to decide here; decisions 5 (site store default — built as `direct`), 6 and 9 of §10 are still open.

## Verdict C2a (2026-11-18, Fable — review stop `0080`)

Read: `feature/pointage-api` 54a4f3f, 3ef003e, e2549b8 against 5c552d2 (migration `0080`, the file route, registry and contract `attendance.ts`, the shared lists, the test lists). Run by me, PGlite only: `db/test/attendance-rules.test.ts` + `permission-matrix.test.ts` = 41 / 41. **Not run by me:** the full suites, the API suite and Postgres 16 (builder's figures in STATUS.md: db 927 passed / 3 skipped, api 400 / 400). **Not seen:** the Sonnet security read the brief asks for; it must be done and clean before the merge.

**Verdict: SHIP after one small fix** (inside `0080`, frozen by its checksum once merged). No merged migration file was edited: the diff adds `0080` only. "Rewritten in place" is a DO block inside `0080` that takes the current body of `app.drive_upload_key` and `app.register_file` and swaps one call (count checked) — accepted, it holds in both migration orders.

Fix first
1. **Self-approval guard on `worker_identity`** (restate `app.decide_text_check` in `0080` from the `0076` body, adding one branch): refused when the decider asked the check (`requested_by`) or proposed the worker (`worker_proposals.proposed_by` for that employee); the owner passes under the same switch `app._owner_may_self_approve()` and stays flagged `selfApproved`. Reason: the admin template can accept a worker and tick his identity alone, and that tick is the brake against invented workers (C-6). Tests: the accepter gets `forbidden_role`, a second `text.check` holder passes, the owner passes and is flagged; the bill guard suite stays green and untouched.

Rulings on the builder's doubts
1. **Drive rewrite: accepted** (above). **Quota pre-check skipped when the usage read is refused: OK** — `register_file` stays the real check under its row lock. Rule for later: any migration that restates these two functions keeps `app._require_drive_file_upload()`; the test "chief stores an encrypted drive file without drive.upload" is the alarm. Known issue: a chief can store unlinked encrypted files of any type up to the company quota (nobody can read them); the purge job below sweeps them.
2. **Shop phone cannot propose a worker or sign: OK.** It is decision 3: the chief logs in with his own face + PIN on the site phone. The shared account only drafts.
3. **`attendance.approve` requires `sites.view_all`: OK.** The office validates every site and the month list is company-wide. An approver limited to his own sites is not for the pilot.
4. **Existing companies' Chef de chantier roles do not get `attendance.draft` (rule of `0012`): OK.** No company is live; a new company gets it from the template; on an older one the owner ticks it.
5. **Yes, add the guard** — fix 1.
6. **CSV: OK** (`attendance.approve`, which carries `employees.view`; gross column only with `wages.view`).
7. **Overtime minutes counted, not valued: OK** (C-7: Mosaid counts, no pay rule in code). The CSV shows the minutes.
8. **Checker and the ID photo: not fixed in `0080`** (it opens nothing new; it uses the RH rules as they are). It goes in the pending RH-folder fix (decision 10), which must land **before CW2 and before the first real ID photo**. That fix does three things: (a) RH with no explicit rule needs `employees.edit` instead of `employees.view` (owner + HR only; covers existing companies with no template change; the Checker and finance lose the folder); (b) the Checker gets **one photo, through the check only**: a read (`text.check`, subject `worker_identity`, check still waiting) that serves the ID document of that check and nothing else; (c) the pin in `attendance-rules.test.ts` ("rh / checker can") flips to "checker cannot browse RH, can open the photo of a waiting check". It restates `app.drive_level` from MP1's `0068` body, so it merges after MP1.

**Keeping and deleting ID photos (default, since the lawyer is not a gate; marked [Verify], Ali's to change):**
- Refused proposal: ID photo and face photo deleted for good **30 days** after the refusal (it is already in the bin and unreadable from the refusal).
- Worker who left: ID photo deleted **12 months after `left_on`**; a worker with no end date counts as left when inactive with no validated day for 12 months. Name, CIN, CNSS number and counted days stay (the month lists need them).
- Encrypted files stored and never attached to a proposal: deleted after 24 hours.
- Both periods are one company setting each (owner + PIN to change), run by the nightly Drive purge job (bytes removal, not built yet: `0064` leaves it for its own review). One purge line per file in the Drive log. Built with the RH-folder fix slice or the Drive purge slice, whichever comes first; nothing needed in `0080` (`decided_at`, `left_on` exist).

Notes, no action before the merge: the head-count fixed at signature still includes a worker refused afterwards (trail only; the month list never counts him); the roster on the site phone lists every active employee of the company (name, face, trade) — CW2 filters to site workers on screen; `worker_busy` tells a chief that a worker is on another site that day (inherent to the rule).

Merge order (integration branch `feature/plan-4b-web`; each merge redoes the pins — 57 codes after C2a — and the run from an empty database)
1. **C2a `0080`** first (fix 1 + clean Sonnet read). Text conflicts only, in the shared lists.
2. **Wholesale G1 / G2 `0087`–`0089`**: no database clash found with `0080` (it restates none of the functions `0080` touches). Either side of C2a; second is simplest.
3. **MP1 tenders `0068`** after C2a, with two changes on its side: its subjects file **cannot stay `0099`** (Achats A3d holds `0099`) — renumber to the next free (`0100`); and its `text_checks` subject list must carry **all nine** (the six of `0080` incl. `worker_identity` + its three). As written it drops `worker_identity` and fails on a database that holds one such check. C2a after MP1 would be worse (`0080` would drop the tender subjects on a database already past them).
4. **RH-folder fix** (ruling 8) after MP1.
5. **Achats A3d `0099`**: independent; any time after C2a for the pins.
6. **MCP M1 `0098`** last: it restates `has_permission` / `is_owner` / `my_permissions`, so its connector-safe list is checked once against every new code (`attendance.*`, tender and price-list codes must all stay closed to connectors).
- When the integration branch meets `main` (which holds `0097`): `0080` is then a lower number merged late; run the "late" order once (`0080` on a database already at `0097`).

Costs: none. For Ali: (1) the two keeping periods above — 30 days after a refusal, 12 months after a worker leaves — OK as defaults? (2) RH folder: finance also loses it under (a) — OK?

**Ali (2026-11-18): retention defaults approved** — refused worker proposal: ID + face photos purged 30 days after refusal; worker who left: ID photo purged 12 months after `left_on` (or 12 months inactive with no validated day); unattached uploads purged after 24 hours. Each period stays a company setting (owner + PIN), run by the nightly Drive purge job.

**Ali (2026-11-18): the CIN typed on the site of a refused worker** — verbatim: "leave them the freedom of choice, either they keep or delete it but we tell them if they choose to delete it it will be forever". Built in `0105`: `workers.reject` has `deleteIdNumber` (default false = keep); true deletes the CIN for good in the same step, and the screen must say it cannot be undone. `workers.delete_id_number` does the same later on a refused proposal. Both need the refusal rights + `employees.view` + the RH folder. The audit row says "CIN supprimé" and keeps no number. The ID card photo follows the refusal rules above (bin, then purge; kept when linked to a kept record, `0101`).

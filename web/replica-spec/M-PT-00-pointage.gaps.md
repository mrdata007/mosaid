# M-PT-00 Pointage (CW2) — Mosaid only

No Odoo reference (the reference's Présences / kiosk screens E-50..E-52 are not copied here): gates 1 and 2 do not
apply (no `.json` spec, no reference image). Gate 3 only: our own baselines with invented data,
`e2e/pointage.spec.ts` (`e2e/__screenshots__/pointage.spec.ts/`, desktop + phone). Plan: plan-construction C-6 / C-7,
M-CH-20 / 21 / 22, Verdict C2a; Ali decisions 10, 16, 18–19 (simple screens: big buttons, faces, short words).

| Id | Screen | Route | Ops | Baseline |
|---|---|---|---|---|
| M-PT-01 | Appel du jour (site chief, phone width first): site + day (today or the 7 days before), faces grid (the site's team first, "Autres ouvriers (N)"), Présent / ½ journée / Absent, overtime ± 30 min, Enregistrer, Signer (PIN by the API's step-up); signed / validated = read only; refused = the office's reason, edit and sign again | `/a/pointage/appel?site=&d=` | `chantiers.list` (sites.view) or `attendance.list` (site phone), `attendance.sheet_get` (+ the previous sheet for the team), `attendance.sheet_save`, `attendance.sheet_sign` | `pointage-roll`, `pointage-signed` |
| M-PT-02 | Ajouter un journalier: face photo + ID card photo (jpeg / png / webp only), name, trade, note | dialog | `POST /v1/files?kind=drive` (ID card, encrypted), `POST /v1/files?kind=catalog` (face), `workers.propose` (no CIN from the site yet) | `pointage-add-worker` |
| M-PT-10 | Feuilles à valider (office): signed sheets (filter: refused / validated / drafts / all), one sheet: days, Valider / Refuser (reason); four-eyes refusal and "a new worker waits" said in words | `/a/pointage/a-valider?st=&s=&p=&d=` | `attendance.list`, `attendance.sheet_get`, `attendance.sheet_validate`, `attendance.sheet_reject` | `pointage-sheets`, `pointage-self-refused` |
| M-PT-11 | Nouveaux journaliers (office): face, trade, site, CIN from the server (idNumber, employees.view; when sent), Voir la carte (on demand), Accepter (CIN / CNSS / trade / type; day rate with wages.edit only), Refuser (reason) | `/a/pointage/journaliers?st=` | `workers.proposals`, `drive_documents.get` + `GET /v1/files/:fileId`, `workers.accept`, `workers.reject` | `pointage-workers` |
| M-PT-12 | État du mois (office): per worker days / half-days / total / overtime / sites, red "Sans n° CNSS", identity check state, gross with wages.view only (server figure), Exporter (CSV) | `/a/pointage/mois?m=&site=` | `attendance.month`, `attendance.without_cnss`, `attendance.export` | `pointage-month` |

Event ids (rule of Comptabilité money.tsx, `pointage/events.ts`): one id per write AND content while pending
(`sheet_save` keyed by the marks; its `deviceAt` is kept with the id because the server's hash includes it), kept after
network / cancelled PIN / unknown answers, renewed only after a refusal that wrote nothing. Photos keep their file id
until the proposal is made. Office decisions carry no event id (the state is the key).

## Gaps (missing ops / fields; proposed contracts)

- **Times are never converted in the browser** (QA blocker 1). The screens print the server's Casablanca text
  and nothing when it is absent. Server step in progress: `attendance.sheet_get` `sheet.signedAtLocal` and
  `workers.proposals` `proposedAtLocal` (text). Read here through local copies of the two ops with these optional
  fields (`pointage/logic.ts` `attendanceSheetGetLocal`, `workersProposalsLocal`); drop them once the contract has
  the fields. Until then: "Signée par X." / "Ajouté par X." with no time.
- **CIN on the proposal** (QA blocker 2). `workers.proposals` is shop-readable, so the CIN never travels in the note.
  Server step in progress: `workers.propose` input `idNumber` and `ProposalRow.idNumber` (employees.view only). The
  site collects the CIN only once the contract's `workers.propose` has `idNumber` (`PROPOSE_TAKES_CIN`); until then
  the office types it from the ID card photo in the accept dialog (prefilled from `idNumber` when the server sends it).
  CIN / CNSS typed: spaces, dashes, dots, slashes dropped, upper case, `^[A-Z0-9]{4,20}$`.
- **CSV** (QA): the file is the server's `attendance.export` text, saved unchanged (UTF-8 BOM added). Cells starting with
  `= + - @` must be quoted by the server (spreadsheet formula injection); the web does not rewrite the server's file.
- **Sites of a shared site phone**: `sites.view` is not shop-safe, so a site phone (attendance.draft only) learns its
  sites from its existing sheets (`attendance.list`). A site phone whose site has no sheet yet sees "Aucun chantier".
  Proposed: `attendance.my_sites` (shop: true) → `[{ projectId, name }]` for the visible sites.
- **The site's team**: the roster is every active worker (verdict C2a note); the screen shows first the workers of the
  sheet and of the site's previous sheet (one more `attendance.list` + `sheet_get`). Proposed: `team: boolean` per roster
  row (members / workers counted on the site in the last 30 days).
- **Correct a validated day** (`attendance.day_correct`, PIN): not on screen yet (validated sheets are read only here).
- **Worker list / E-10 Chantier group** (`workers.list` / `workers.save`): not on these screens (Employés app, W12).
- **Photo size**: phone cameras can exceed the 5 MB face limit: refused with "Photo trop lourde : reprenez-la"; no
  downscale in the browser yet.
- **ID card for the office**: "Voir la carte" goes through `drive_documents.get` (RH folder rules of the server). The
  RH-folder fix (verdict C2a ruling 8, Ali decision 16) is **not on this base**: until it lands, whoever the server
  lets read the RH folder sees the card. The site never sees it (no preview, no read back).
- **Proof photo / lot per day / worked minutes** (`proofPhotoPath`, `lotId`, `minutes` of sheet_save): sent null.
- The replica build does not show the tile on the home grid (the catalogue's 33 tiles only); direct links work.

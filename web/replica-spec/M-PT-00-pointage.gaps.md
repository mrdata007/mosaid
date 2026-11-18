# M-PT-00 Pointage (CW2) — Mosaid only

No Odoo reference (the reference's Présences / kiosk screens E-50..E-52 are not copied here): gates 1 and 2 do not
apply (no `.json` spec, no reference image). Gate 3 only: our own baselines with invented data,
`e2e/pointage.spec.ts` (`e2e/__screenshots__/pointage.spec.ts/`, desktop + phone). Plan: plan-construction C-6 / C-7,
M-CH-20 / 21 / 22, Verdict C2a; Ali decisions 10, 16, 18–19 (simple screens: big buttons, faces, short words).

| Id | Screen | Route | Ops | Baseline |
|---|---|---|---|---|
| M-PT-01 | Appel du jour (site chief, phone width first): site + day (today or the 7 days before), faces grid (the site's team first, "Autres ouvriers (N)"), Présent / ½ journée / Absent, overtime ± 30 min, Enregistrer, Signer (PIN by the API's step-up); signed / validated = read only; refused = the office's reason, edit and sign again | `/a/pointage/appel?site=&d=` | `chantiers.list` (sites.view) or `attendance.my_sites` (site phone), `attendance.sheet_get` (+ the previous sheet for the team), `attendance.sheet_save`, `attendance.sheet_sign` | `pointage-roll`, `pointage-signed` |
| M-PT-02 | Ajouter un journalier: face photo + ID card photo (jpeg / png / webp only), name, CIN, trade, note | dialog | `POST /v1/files?kind=drive` (ID card, encrypted), `POST /v1/files?kind=catalog` (face), `workers.propose` (CIN as `idNumber`) | `pointage-add-worker` |
| M-PT-10 | Feuilles à valider (office): signed sheets (filter: refused / validated / drafts / all), one sheet: days, Valider / Refuser (reason); four-eyes refusal and "a new worker waits" said in words | `/a/pointage/a-valider?st=&s=&p=&d=` | `attendance.list`, `attendance.sheet_get`, `attendance.sheet_validate`, `attendance.sheet_reject` | `pointage-sheets`, `pointage-self-refused` |
| M-PT-11 | Nouveaux journaliers (office): face, trade, site, CIN from the server (idNumber, employees.view; when sent), Voir la carte (on demand), Accepter (CIN / CNSS / trade / type; day rate with wages.edit only), Refuser (reason; keep or delete the CIN), Supprimer la CIN on a refused one | `/a/pointage/journaliers?st=` | `workers.proposals`, `drive_documents.get` + `GET /v1/files/:fileId`, `workers.accept`, `workers.reject` | `pointage-workers` |
| M-PT-12 | État du mois (office): per worker days / half-days / total / overtime / sites, red "Sans n° CNSS", identity check state, gross with wages.view only (server figure), Exporter (CSV) | `/a/pointage/mois?m=&site=` | `attendance.month`, `attendance.without_cnss`, `attendance.export` | `pointage-month` |

Event ids (rule of Comptabilité money.tsx, `pointage/events.ts`): one id per write AND content while pending
(`sheet_save` keyed by the marks; its `deviceAt` is kept with the id because the server's hash includes it), kept after
network / cancelled PIN / unknown answers, renewed only after a refusal that wrote nothing. Photos keep their file id
until the proposal is made. Office decisions carry no event id (the state is the key).

## Gaps (missing ops / fields; proposed contracts)

- **Times (0105)**: the screens print the server's Casablanca wall-clock text (`signedAtLocal`, `proposedAtLocal`,
  'YYYY-MM-DDTHH:MM') laid out as '18/11/2026 10:00' by moving the digits (`logic.ts wallClock`): no Date, no time
  zone in the browser; nothing printed when null.
- **CIN (0105)**: typed on the site and sent as `workers.propose` `idNumber` (contract CinRef: 1 or 2 letters then
  digits), never in the note; read back only as `ProposalRow.idNumber` (employees.view + RH folder); the office's
  accept dialog is prefilled from it (CIN / CNSS typed there: `^[A-Z0-9]{4,20}$` after dropping spaces, dashes,
  dots, slashes). The site's sites: `attendance.my_sites`.
- **Keep or delete a refused worker's CIN** (Ali 2026-11-18: "leave them the freedom of choice, either they keep or
  delete it but we tell them if they choose to delete it it will be forever"). The office's Refuser dialog offers
  "Garder la CIN" (default) / "Supprimer la CIN" with "supprimée pour toujours : impossible de la récupérer"; a
  refused proposal whose CIN is still kept has "Supprimer la CIN" (same warning). **NOT IN THE CONTRACT YET**
  (being added on `feature/pointage-ops`): coded against local definitions in `pointage/logic.ts`:
  `workers.reject` + `deleteIdNumber?: boolean` (sent only when "Supprimer" is chosen, so "Garder" works on today's
  server; today's server refuses the key and the screen says deletion is not possible yet, nothing refused) and
  `workers.delete_id_number { proposalId } -> { ok }` (name guessed; rename to the server's when it lands). Replace
  both with the contract's ops then.
- **CSV** (QA): the file is the server's `attendance.export` text, saved unchanged (UTF-8 BOM added). Cells starting with
  `= + - @` must be quoted by the server (spreadsheet formula injection); the web does not rewrite the server's file.
- **The site's team**: the roster is every active worker (verdict C2a note); the screen shows first the workers of the
  sheet and of the site's previous sheet (one more `attendance.list` + `sheet_get`). Proposed: `team: boolean` per roster
  row (members / workers counted on the site in the last 30 days).
- **Correct a validated day** (`attendance.day_correct`, PIN): not on screen yet (validated sheets are read only here).
- **Worker list / E-10 Chantier group** (`workers.list` / `workers.save`): not on these screens (Employés app, W12).
- **Photo size**: phone cameras can exceed the 5 MB face limit: refused with "Photo trop lourde : reprenez-la"; no
  downscale in the browser yet.
- **ID card for the office**: "Voir la carte" goes through `drive_documents.get` (RH folder rules of the server, 0105).
  The site never sees it (no preview, no read back).
- **Proof photo / lot per day / worked minutes** (`proofPhotoPath`, `lotId`, `minutes` of sheet_save): sent null.
- The replica build does not show the tile on the home grid (the catalogue's 33 tiles only); direct links work.

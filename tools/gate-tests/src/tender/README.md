# G-tender: what Ali puts in the folder

Folder: `C:\dev\erp-data\a-deposer\6-marches-publics` (or set `MOSAID_TENDER_SET`). Nothing from it is copied into the repo.

1. One sub-folder per tender (any name). Inside, up to three files whose name has RC, CPS or BPU as a word: `RC.pdf`, `CPS.pdf`, `BPU.pdf` (png / jpg pages also work). A tender may lack one; its fields are then not scored.
2. `npm run g-tender -- --make-labels` writes an empty `labels.csv` in that folder (never overwrites). Fill one row per tender; leave a cell empty to skip that field.

| Column | What to write |
|---|---|
| tender | the folder name (do not change) |
| deadline_date / deadline_time | `2026-03-12` / `10:30` |
| caution_provisoire, estimation | amount in dirhams, e.g. `12000` or `12000,50` |
| qualification | as printed, e.g. `A3 classe 4` (compared ignoring spaces, punctuation, case) |
| visite | `none` if no site visit, else the day `2026-03-05` |
| ouverture | opening day `2026-03-12` |
| penalty_per_mille | penalty per day of delay, per 1000 of the contract (0.1 % per day = `1`) |
| payment_days | number of days to pay |
| papers | codes separated by `;`: declaration_honneur, attestation_fiscale, attestation_cnss, registre_commerce, caution_provisoire, certificat_qualification, agrement, pouvoirs, cps_signe, attestation_visite, offre_technique, offre_financiere, autre |
| price_lines | `no|unit|quantity` separated by `;`, e.g. `1|m3|120;2|U|4` (quantity may be empty) |
| checked_by_ali | `x` once a second person has checked the row |

3. Estimate (no cost, no call): `npm run g-tender`. A tender folder with no row in `labels.csv` is left out.
4. Real run (Ali, needs `ANTHROPIC_API_KEY` and a spend OK): `npm run g-tender -- --confirm-spend --max-usd 10`. One call per file, first 20 pages only (`--max-pages` to change; long CPS files are cut and the run says so). Report in `out/`: scores, tokens, cost; no tender content.

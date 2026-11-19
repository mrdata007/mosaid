# Excel / CSV imports ("Importer") — design and build plan

*Date: 2026-11-19 · Author: Fable (architect) · Status: **proposed, waiting for Ali** · Nothing was built, installed or run for this plan. The repo was read at main `5443808`; library facts were read from the npm registry, its advisory API, GitHub and GitLab today (see Sources).*

## For Ali — 10 lines

1. **One "Importer" button in each list** (Clients, Fournisseurs, Articles, Stock, Factures, Employés, Tarifs, Bordereau). You pick an `.xlsx` or `.csv`, the app guesses which column is which (French, Arabic, with or without accents), you correct it if needed.
2. **A test first, always.** "Tester" saves nothing and lists every problem line by line in French ("ligne 14 : ICE invalide (14 chiffres au lieu de 15)"). Only then "Importer".
3. **Same rules as the screens.** The import calls the very same operations as the forms, so a line the form would refuse is refused, with the same rights. Nothing is written "around" the rules.
4. **The same file twice creates nothing twice.** Each line has a key (ICE, article code, invoice number…) remembered by the system.
5. **Every real import asks your PIN.** Opening invoices also ask you to type the expected total; if the file's total differs, nothing is imported.
6. **A ready-made model file per list** to download and fill, and at the end a result report plus a file of the refused lines to fix and send again.
7. **Limits:** 5 MB, 5 000 lines per file (1 000 for opening invoices, 500 for a bordereau). Bigger: cut the file. Long imports run in small steps with a progress bar.
8. **Safety:** files with macros (`.xlsm`), old `.xls`, renamed files, "zip bombs" are refused. The file itself is never kept on the server; its lines are kept at most 24 h. CINs are never written in logs or reports in full.
9. **One library to install, once:** `read-excel-file` **9.3.14** (free, MIT licence, no known flaw, 3 weeks old). Cost: **0 MAD, no new service, no monthly fee.**
10. **Your calls (section 10):** who may import, employees without a photo, the Checker flood after a big partner import, RC number, opening stock by lot.

---

## 1. What exists today (checked in the repo)

| Piece | State | Where |
|---|---|---|
| Odoo import CLI: read CSV/XLSX, header matching (accents folded, aliases), amount / date / ICE parsers, dry run, replay-safe load | built, 84 tests, **CLI only, owner only**, opens its own DB connection | `tools/odoo-import/src/{table,spec,values,validate,plan,load,session}.ts`, `MAPPING.md` |
| `import_refs` table: (company, source `odoo`, entity, external ref) unique -> our record. Owner only | built | `db/migrations/0042_odoo_import.sql` |
| Opening unpaid items: `app.add_customer_open_item` (sales.post), `app.add_supplier_open_item` (purchases.post); `opening_ref` unique per company | DB functions exist, **no API op, no screen** | `0042` |
| Opening stock: `stock.post` type `opening` (stock.post; **not** PIN, **not** replay-safe) | built | `contract/src/ops/stock.ts`, `api/src/registry/stock.ts` |
| Partner create: `customers.create` / `suppliers.create` (partners.edit), opens a Checker check; ICE = 15 digits (`app.is_valid_ice`), ICE unique per company and table | built | `contract/src/ops/partners.ts`, `0024` |
| Articles: `items.save` (catalog.edit; price keys need sale_prices.view); `units.save`; code unique per company | built | `contract/src/ops/catalog.ts` |
| Employees / day workers: `workers.save` (employees.edit; day rate needs wages.edit; CIN/CNSS open an identity check), `employees.set_wage` (wages.edit). **A face photo `file:<uuid>` is required on create** | built | `contract/src/ops/attendance.ts`, `0080` `app.save_employee` |
| Price lists: `price_lists.save`, `price_list_rules.save` (pricelists.manage; `duplicate_rule` 409) | built | `contract/src/ops/wholesale.ts` |
| Tender lines: `tender_lines.import` (tenders.manage; 1..500 lines, all or nothing, **appends: not replay-safe**); the web reads pasted rows | built | `contract/src/ops/tenders.ts`, `web/src/apps/marches/logic.ts` |
| Upload route: session before body, 5 MB cap, type from bytes; ZIP central-directory check that accepts only real xlsx/docx parts and refuses macros (`vbaProject.bin`), encrypted entries, path tricks | built | `api/src/files/routes.ts`, `api/src/files/drive-sniff.ts` (`zipKind`) |
| Executor: one op = one fixed SQL statement in one transaction, with session, PIN (`stepUp`), plan gate, pack gate | built | `api/src/executor.ts` |
| Replay pattern for money writes (`client_events`, `*_once`) | built | `0047_money_events.sql` |
| Construction pack gate (`pack_off`) by op name / input | built | `contract/src/ops/pack.ts`, `0175` |
| List screen as data (`ListViewDef`), gear / Actions menu | built | `web/src/views/list/` |
| Excel library in the API or the web | **none** (`exceljs ^4.4.0` only in the two dev tools) | `api/package.json`, `web/package.json` |
| RC number / e-mail on a customer or supplier; a catalogue of services; an op that creates a stock lot | **not in the database** | `0024 _partner_fields`, `catalog.ts`, `inventory.ts` |

---

## 2. Decisions

### D1 — Library: `read-excel-file` 9.3.14, exact pin

Checked today (npm registry, npm advisory API, GitHub, GitLab):

| | exceljs | SheetJS (`xlsx`) | read-excel-file |
|---|---|---|---|
| Latest on npm | 4.4.0, **2023-10-19** (one prerelease since) | 0.18.5, **2022-03-24**; newer versions are only on the vendor's own CDN, not on npm | 9.3.20 (today); 162 versions since 2018 |
| Maintenance | stalled 3 years, 829 open issues, last push 2025-01 | npm copy abandoned | very active, single maintainer |
| Licence | MIT | Apache-2.0 | MIT |
| Known flaws (npm advisory API today) | none direct; pulls `tmp` (high, fixed in 0.2.6) and `uuid@8` (moderate, cannot be fixed without an override) | **2 high, unfixed on npm**: prototype pollution (<0.19.3), ReDoS (<0.20.2) | none (package and its 6 dependencies) |
| Size / dependencies | 21.8 MB, 9 direct deps, large tree | 7.5 MB, 7 deps | 2.5 MB, 4 direct deps, 7 packages in all (~4.3 MB) |
| Reads / writes | both | both | read only |
| Weekly downloads | 29.5 M | — | 5.8 M |

**Pick: `read-excel-file@9.3.14`** (published 2026-10-29, 21 days old; integrity `sha512-rfEpNMthm/REIpSCLnGTrQD5aW+U9rrhFuGYF+XRO8Soz+7b+rAOW1z2vJbNiEINbFPbjRW16vz0KnX41Si9qw==`), in `api/` only.

- SheetJS is out: the npm copy has two unfixed high flaws, and the fixed versions are not on the npm registry (Ali approved an npm install only).
- exceljs is out for the server: unmaintained, heavy, two flagged dependencies. It stays in the dev tools where it already is.
- Versions 9.3.15–9.3.20 are 0–8 days old (too young); they add features only (short schema form, `_x` escapes, `ArrayBufferView` input), no security fix.
- Install command (once, Ali approved): `npm install read-excel-file@9.3.14 --save-exact --before 2026-11-05 --ignore-scripts` in `api/`. `--before` makes every dependency at least 2 weeks old too. Expected lock: saxen 11.2.0, fflate 0.8.3 (the version that fixes the ZIP64 endless loop GHSA-px8p-9vwx-vf98), worker-f 0.1.21, unzipper-esm 0.13.3, graceful-fs 4.2.11, node-int64 0.4.0. No package has an install script. The builder checks the lock against this list and runs `npm audit` before the commit.
- Weak points, accepted and contained: one maintainer owns 3 of the 7 packages; many small releases; two breaking majors in 2026. Contained by the exact pin, the lock file, `npm ci`, and by D3 (the library never sees the raw upload). We use one function only (`readSheet(buffer)` from `read-excel-file/node`: rows of string / number / boolean / Date), behind `api/src/imports/xlsx-read.ts`, so a swap later touches one file.

### D2 — Parsing happens on the server

One reader for both formats, one set of rules, nothing added to the web bundle (there is a bundle budget), and the browser is not trusted anyway. The web sends raw bytes (as `/v1/files` does today) and never interprets a cell.

### D3 — The uploaded file is never trusted, never stored

Order of checks on `POST /v1/imports` (`api/src/imports/routes.ts`), each one refusing before the next costs anything:

1. Per-IP rate limit, session before the body, shop phone refused, `data.import` + plan must be `full` + pack gate for pack targets — all **before a body byte is read**.
2. 5 MB cap (`FILE_MAX_BYTES`, by `Content-Length` and while reading).
3. Type from the bytes only; the file name and its extension are ignored. `PK..` -> xlsx path. `D0 CF 11 E0` -> refused "ancien format .xls : enregistrez en .xlsx". PDF / image / anything else binary -> refused. Otherwise text -> CSV path.
4. **xlsx gate** (`api/src/imports/xlsx-safe.ts`, our own code, Node `zlib` only):
   - `zipKind` rules as today (only Excel parts, no `vbaProject.bin` / ActiveX / embedded programs, no encrypted entry, no `..`), plus: no ZIP64, at most 100 entries, no duplicate names.
   - Each needed part is inflated by us with `inflateRawSync(..., { maxOutputLength })`: at most 30 MB per part and 40 MB in all. This counts the **real** bytes, so a zip bomb that lies about its sizes stops here.
   - Any XML part containing `<!DOCTYPE` or `<!ENTITY` is refused (XXE, entity bombs), whatever the library would do.
   - `<row` tags counted in the sheet: over the row cap -> refused before parsing.
   - The checked parts are **re-packed into a fresh, uncompressed zip written by us**; only that clean zip reaches the library. No second zip reader can see something our check did not see.
5. Parse in a **worker thread** with a 15 s limit and a memory limit; one parse at a time per API process (a second waits, a third gets 429). A crash or timeout kills the worker, not the API.
6. Caps after parsing: 5 000 data rows (1 000 for opening invoices, 500 for tender lines), 60 columns, 2 000 characters per cell. First sheet only (or the sheet named like our template); the screen says which sheet was read.
7. Formulas are never evaluated: the saved value is read as plain data. A cell text starting with `=`, `+`, `-`, `@` is just text on the way in.
8. The parsed rows go to a staging table (D5); the file bytes are dropped. **Nothing is written to disk.**

CSV: our own reader moved from the Odoo tool (RFC 4180, `;` `,` or tab guessed, BOM). Encoding: UTF-8, else Windows-1252 (what French Excel writes), told on the preview; no NUL byte, not starting with `<`.

### D4 — The engine is a batch runner of the existing ops (no parallel write path)

A target never has SQL of its own. For each file row it gives **steps**: `{ op: 'customers.create', input: {...} }`. The engine:

- validates each input with **that op's own zod schema** (`entry.op.input`), then runs **that op's own registry SQL** (`entry.sql`, `entry.params`);
- inside one transaction per chunk, as the caller: session -> shop refusal -> PIN check -> `SET LOCAL ROLE app_user` + context -> plan gate -> pack gate per op name — the same sequence as `runOp`;
- with a `SAVEPOINT` per row, so one refused row does not undo its neighbours; the database error is mapped by the existing `mapDbError` to the same code the screen would show.

New helper `runBatch(deps, token, rows, { commit })` in `api/src/executor.ts`, next to `runOp`, sharing its gates (REVIEW STOP: it is the trust boundary).

**Dry run = the real thing, rolled back.** "Tester" runs exactly the same steps and ends each chunk with `ROLLBACK`. So the test shows the true database refusals (rights, duplicates, closed project…), not a guess. What a rollback cannot show — two rows of the same file fighting each other — is checked in code over the whole file at upload (same ICE twice, same code twice, same invoice number twice).

Target registry, `api/src/imports/targets/<target>.ts`, one file each:

```
key, labels, pack: boolean, maxRows, partial: boolean, needs: permission codes (shown; the ops enforce)
fields: [{ key, labelFr, labelAr, aliases[], required, kind, pii?, example, help }]   -> contract/src/imports/fields.ts (shared with the web)
options: zod schema (default depot, start date, price list, tender, control total…)
lookups(ctx): existing READ ops run as the caller (units.list, locations.list, vat.rates, items.list…)
parseRow(cells, lookups, options) -> { record, key } | issues[]        (pure)
fileChecks(records) -> issues[]                                          (pure, whole file)
existing(record, lookups) -> id | null                                   ("already in the ERP")
steps(record, lookups, options) -> [{ op, input }]
```

Shared pure code, moved (with its tests) from `tools/odoo-import` to `contract/src/imports/`: `values.ts` (parseMoney, parseDate, parseBool, normalizeIce, fold), `headers.ts` (normHeader, resolveColumns), `csv.ts`. The Odoo CLI keeps working untouched; re-pointing it at the shared code is a last, optional slice.

### D5 — Jobs, chunks, progress

Staging in the database, not in memory and not on disk:

- `import_jobs`: id (made by the web, so an upload retry is the same job), company, target, file name, sha256, headers, mapping, options, `mapping_hash`, status, cursor, counts, created by / at. Status: `uploaded -> mapped -> checking -> checked -> importing -> done` (+ `cancelled`, `expired`).
- `import_job_rows`: job, row number (the line in the file), cells (jsonb), row key, status (`ok | warning | error | created | updated | exists | already_imported`), code, message parameters (already masked), target id.
- RLS: the job header for its author and the owner; the cells for the author only. `app_user` gets no direct write: everything through `app.import_*` functions (data.import).
- **Cells are deleted when the job ends, and at the latest after 24 h** (`npm run purge-imports`, same pattern as `purge-events`). The result lines (row number, status, message) are kept 90 days.

Calls: the web loops `POST /v1/imports/:id/check` then `POST /v1/imports/:id/run`, each with `{ fromRow }`, **100 rows per request** (a few seconds; the 15 s statement limit is never near). The answer carries the new cursor and counts; the screen shows "1 300 / 4 812". Closing the browser loses nothing: the job shows "Reprendre". No queue, no background service.

- Changing the mapping or an option clears the results and returns to `mapped`.
- `run` is refused unless the job is `checked` with the **same** `mapping_hash`.
- One import at a time per company and target (advisory lock taken in each chunk's transaction; a second one gets 409 `import_busy`).
- Limits per company: 20 uploads a day, 3 open jobs (in `app.import_job_create`).
- **Every `run` request is a PIN (`stepUp`) call, for every target** (stricter than the forms on purpose: a bulk write is a sensitive act). If the 5 minutes pass mid-way the web asks the PIN and continues.
- `partial` targets (partners, articles, stock, employees, price lists): "Importer les N lignes valides"; refused lines go to the error file. **All-or-nothing targets** (opening invoices, tender lines): any error blocks the import, and the whole file runs in **one** transaction (that is why they are capped at 1 000 / 500 rows).

### D6 — Replay key

One mechanism for all targets, the one the Odoo import proved: **`import_refs`**, widened to source `file` (0195).

- Each row has a key from its content (per target, section 3). Before a row runs: key already in `import_refs` -> `already_imported`, nothing done.
- After the create op, **inside the same savepoint**, the key is recorded (`app.import_ref_claim`). The unique index `(company, source, entity, external_ref)` is the hard guarantee: two imports racing on the same key -> the second one's row is rolled back and reported `already_imported`.
- Before that, `existing()` looks for the record typed by hand or loaded from Odoo (same ICE, same code, same reference) -> `exists`: linked, **never changed**.
- A lost answer and a retried chunk are therefore harmless; the stored row status keeps the report exact.
- Keys holding personal data (CIN) are stored as a SHA-256 of company id + value, never in clear.
- v1 is **create-only**, except price lists (D7 target 6), where sending the list again to change prices is the point.

### D7 — Rights

- New permission **`data.import`** (0195; not shop-safe, not connector-safe): needed to see the button and to call any import route. Templates: owner (has every code) and `admin`. Existing companies: owner only until he ticks it for a role. [Question 1]
- On top of it, **each step's own op enforces its own permission** in the database, as on the screen. A caller without `sale_prices.view` is not offered the price columns; if he maps them anyway the rows fail `forbidden_role`, as the form would.
- Never for shop phones, never through the MCP connector.
- Pack: targets `tender_lines` and `site_opening_stock` are in the construction pack. Rule in `contract/src/ops/pack.ts`: `CONSTRUCTION_PACK_IMPORT_TARGETS`; `isConstructionPackCall` treats an `imports.*` call naming one of them as a pack call; the routes check it before the body; the by-id reads leave pack jobs out in SQL while the pack is off (the `checks.waiting` pattern, with a test keeping the two lists equal); `pack_off` cases added to `api/test/construction-pack.test.ts`. `data.import` itself is a general code (not in the pack list).

### D8 — Templates, reports, formula injection

- **Template per target**: `GET /v1/imports/templates/:target` -> `.xlsx` made on request from the target's field list (so it can never drift from the importer): header row, one example row, columns ICE / IF / CIN / code / phone / reference formatted as **Text** (Excel otherwise eats leading zeros and turns a 15-digit ICE into `1,52E+14`), a second sheet "Aide" (required fields, accepted values). No company data inside.
- Written by a small writer of our own (`api/src/imports/xlsx-write.ts`, ~150 lines: uncompressed zip + inline strings, reusing the zip writer of D3). No second library. Every cell is an inline string, which Excel never treats as a formula.
- **Result report**: on screen (created / already there / refused, per reason) and `GET /v1/imports/:id/report` -> `.xlsx` of the refused and warned lines: the original columns plus "Ligne" and "Erreur", ready to fix and send again.
- **Neutralising**: in every file we produce, a cell whose text starts with `=`, `+`, `-`, `@`, tab or carriage return gets a leading `'` (one helper `safeCell`, used by the writer itself so no caller can forget). Personal-data columns are masked in the report (`BK•••••56`); a masked value sent back is refused by validation, so it can never overwrite real data.
- Messages: one catalogue `contract/src/imports/messages.ts` (code + parameters -> French sentence), used by the screen and by the report. Arabic header aliases are recognised; messages are French in v1.
- Logs: job id, target, counts and error codes only. **Never a cell value.**
- Dates are plain days (`YYYY-MM-DD`) read on the server; job times are sent by the server already written for Morocco. The web converts nothing.

---

## 3. Targets: fields and rules

`*` = required. Every amount is typed in MAD and stored in centimes by the existing `parseMoney` (refuses `1,234`: ambiguous). Quantities: up to 3 decimals. References to other records are by code / name / ICE, never by id, and are resolved inside the caller's company only.

### T1 — Clients, Fournisseurs -> `customers.create` / `suppliers.create` (partners.edit)

| Column | Field | Rule |
|---|---|---|
| Nom* | name | 1–120 |
| Raison sociale | legalName | default = Nom when a company |
| Type | isCompany | Société / Particulier, oui / non; default Société |
| ICE | ice | 15 digits after removing spaces, dots, dashes; a number cell that lost leading zeros is padded back with a warning; else error |
| IF | taxId | text ≤ 60 |
| Adresse, Adresse 2, Code postal | address | joined with ", " (≤ 300) |
| Ville | city | |
| Téléphone | phone | a number cell of 9 digits gets its `0` back, with a warning |
| Délai de paiement (jours) | paymentTermsDays | 0–3650 |

Key: `ice:<ICE>`, else `name:<folded name>`. In the file: same ICE twice, or same name twice without ICE -> error on the second. In the ERP: same ICE -> `exists`; no ICE and exactly one partner with that name -> `exists`; several -> error "plusieurs fiches portent ce nom". Each new partner opens its Checker check, as the form does. Photo: the web placeholder (no `photoPath` sent), as the web form. **RC and e-mail: no field in the database -> shown as "colonne non importée".** [Question 4]

### T2 — Articles -> `items.save` (catalog.edit; price columns: + sale_prices.view)

| Column | Field | Rule |
|---|---|---|
| Code | code | ≤ 40; blank -> the server's next `IT-nnnn`, and then the key is the name |
| Désignation* | name | |
| Unité* | baseUnitId | by unit code (accents / case folded); unknown -> error, or created by `units.save` when the option "Créer les unités manquantes" is ticked |
| Prix de vente | salePriceCentimes | in the company's mode (HT or TTC), told on the screen |
| TVA % | saleVatRateBp | must be an active rate (`vat.rates`); required with a price |
| Stock minimum | minQtyBase | |
| Suivi par lot | tracksBatches | oui / non |
| Poids (g) | weightGrams | |
| Code-barres | barcodes | one code, base unit |

Key: `code:<code>` (else `name:`). Existing code -> `exists`. Purchase cost is not a field (cost comes from stock movements: T3). **Services: no catalogue in the database -> out of v1.** Fabricated products with steps (`products.save`) are not in this target.

### T3 — Stock d'ouverture -> `stock.post` type `opening` (stock.post)

| Column | Field | Rule |
|---|---|---|
| Code article* | itemId | must exist |
| Dépôt | locationId | by name; blank -> the option "dépôt par défaut" |
| Quantité* | qtyBase | > 0, base unit |
| Coût unitaire* or Valeur totale* | totalValueCentimes | one of the two; unit cost × quantity is computed on the server and shown in the test; on the company's cost basis (HT / TTC told on the screen) |

Key: `item:<id>|loc:<id>`: **one opening per article and depot**; a second file for the same pair is `already_imported` (a different quantity is a warning: "corrigez par un comptage"). Article followed by lot -> error in v1 (no op creates a lot today). [Question 5]

**T3b — Stock d'ouverture chantier (pack)**: same op with the site's project; only site stores in mode `suivi` (a `direct` store is refused); the caller must see the site (the database's site wall answers `not_found`). Refused whole with `pack_off` when the pack is off.

### T4 — Factures impayées d'ouverture (money) -> two **new ops** on existing functions

`customer_open_items.add` -> `app.add_customer_open_item` (sales.post, `stepUp`); `supplier_open_items.add` -> `app.add_supplier_open_item` (purchases.post, `stepUp`). No migration: the functions exist (0042). A future screen would use the same two ops.

| Column | Field | Rule |
|---|---|---|
| N° de facture* | reference (`opening_ref`) | unique per company (database); supplier side: when two suppliers share a number the reference becomes "<n°> — <fournisseur>" |
| Client* / Fournisseur* | partner | by ICE first, else exact name; not found / several -> error |
| Date* | date | ≤ the option "date de reprise" and ≤ today |
| Échéance | dueDate | ≥ date |
| Reste à payer* | amountCentimes | > 0 |
| N° facture fournisseur | supplierRef | supplier side |

Options: **date de reprise*** and **total attendu*** (typed by the user). All or nothing, one transaction, ≤ 1 000 rows; inside the transaction the sum stored must equal both the file's sum and the typed total, else rollback `totals_mismatch`. Key: the reference (the database's own unique index is the second lock). Never `app.post_invoice`: openings stay outside our numbering and VAT summaries, as decided for Odoo. A partner holding a lump opening balance is refused (`already_decided`), as today. [Question 3]

### T5 — Employés et journaliers -> `workers.save` (employees.edit) [+ `employees.set_wage`]

| Column | Field | Rule |
|---|---|---|
| Nom* | displayName | ≤ 80 |
| Matricule | key only | optional; makes two people with the same name importable |
| Type | workerKind | permanent / journalier / tâcheron; default from the list the button was pressed in |
| Métier | trade | ≤ 60 |
| CIN | idNumber | optional; 4–20 letters / digits; opens the Checker's identity check, as the form |
| N° CNSS | cnssNumber | optional |
| Date d'embauche | hiredOn | |
| Base de paie, Taux journalier | payBasis, dayRateCentimes | **only offered to a caller holding wages.edit** |
| Coût horaire | `employees.set_wage` | wages.edit; second step in the same savepoint |

Key: `mat:<matricule>`, else `cin:<sha256>`, else `name:<folded name>`; same name twice with neither -> error "ajoutez un matricule". CIN: masked in every message, report and preview once the column is mapped; never logged; purged with the cells. **Face photo: required by the database; a file cannot carry one.** [Question 2]

### T6 — Tarifs de gros -> `price_list_rules.save` (pricelists.manage)

Option: the price list (an existing one, chosen on the screen). Columns: Code article*, Unité (base unit or one of the article's packagings), Quantité minimum (default 0), Prix fixe **or** Remise %, Valable du / au. **Upsert**: same list + article + unit + minimum + period -> the price is updated if different (`updated`), untouched if equal; otherwise created. Sending the same file again changes nothing.

### T7 — Bordereau des prix (pack) -> `tender_lines.import` (tenders.manage), reused as is

Option: the tender (and lot), taken from the tender screen the button is on. Columns as the paste box today: N° prix, Désignation*, Unité, Quantité, Prix unitaire HT, TVA %; a row with only a designation is a section. One call, ≤ 500 lines, all or nothing. Key: `tender:<id>|sha256(lines)`, recorded in the same transaction, because the op appends: the same bordereau sent twice to the same tender is refused "déjà importé". The paste box stays; its parser moves to the shared code.

---

## 4. Migrations (only 0195–0199)

- **`0195_imports.sql`** — permission `data.import` (+ `admin` template; `db/src/permissions.ts`, web `PERMISSION_CODES`); `import_jobs`, `import_job_rows` with RLS; `import_refs`: `source IN ('odoo','file')`, entity list widened (`employee`, `stock_opening`, `price_rule`, `tender_lines`); functions `app.import_job_create`, `import_job_set_mapping`, `import_chunk_begin` (lock, state and hash checks, returns the slice), `import_chunk_save`, `import_job_finish`, `import_job_cancel`, `import_ref_claim`, `import_refs_find` (data.import; the 0042 owner-only functions stay as they are), `import_purge`.
- **`0196`** — kept for the review fixes of 0195.
- **`0197`** — only if Ali says yes to Question 4 (RC on partners).
- **`0198`, `0199`** — spare. Nothing else needs a migration.

## 5. Ops and routes

Public ops (`contract/src/ops/imports.ts`, `api/src/registry/imports.ts`), one statement each:
`imports.targets` (targets the caller may use, with fields; pack ones left out when off) · `imports.list` · `imports.get` · `imports.rows` (paged results; filter errors) · `imports.set_mapping` · `imports.cancel` — all `data.import`. `customer_open_items.add`, `supplier_open_items.add` (`stepUp`).

Internal ops (never public): `imports.stage`, `imports.chunk_begin`, `imports.chunk_save`, `imports.finish`, `imports.ref_claim`, `imports.refs_find`, `imports.partner_index` (id, name, ICE of the company's customers or suppliers; partners.view).

Routes (`api/src/imports/routes.ts`, raw bytes, the `/v1/files` hooks): `POST /v1/imports?id=&target=` (upload) · `POST /v1/imports/:id/check` · `POST /v1/imports/:id/run` (PIN) · `GET /v1/imports/:id/report` · `GET /v1/imports/templates/:target`. Downloads carry the sandbox CSP, `nosniff`, `attachment`, `no-store`.

## 6. Screens (web)

- `ListViewDef.importTarget?: ImportTargetKey`: the list's gear menu shows "Importer" when the caller holds `data.import` and the target's `needs`. Lists: Clients, Fournisseurs, Articles, Stock (Inventaire), Factures clients / fournisseurs (Comptabilité), Employés, a price list's page, a tender's Bordereau tab.
- One screen `web/src/views/import/ImportScreen.tsx`, four steps like Odoo: **Fichier** (drop zone, "Télécharger le modèle", limits) -> **Colonnes** (each file column with its first 5 values and a dropdown of our fields; suggested ones pre-filled; required ones missing in red; the target's options) -> **Test** (progress, counts, table of lines with a "erreurs seulement" filter, "Télécharger les lignes refusées") -> **Import** (PIN, progress, result, link back to the list).
- "Imports récents" (history, resume) from the same gear menu.
- The job id is made when the screen opens and reused on retry; buttons lock on the first click (the money-dialog rule in `web/src/apps/comptabilite/money.tsx`). The web computes no amount and converts no date.

---

## 7. Tests / acceptance

**Parsers (contract, moved from the Odoo tool):** amounts (`1 234,56`, `1.234,56`, `12 000,00 DH`, number cells; `1,234` refused), dates, ICE (padding, 14 digits refused), header matching for French, Arabic, accents, synonyms; CSV with `;`, quotes, BOM, Windows-1252.

**Malicious and wrong files (api, fixtures built in the test, nothing downloaded):**
- zip bomb with honest sizes and one with **lying** sizes -> refused, in under 2 s and under 100 MB of memory; the API still answers afterwards.
- huge sheet (200 000 rows inside 5 MB) -> refused at the row count, before parsing.
- `.xlsm` (`vbaProject.bin`), encrypted xlsx, ZIP64, duplicate entry names, `..` path -> refused.
- XML with `<!DOCTYPE` / `<!ENTITY` -> refused.
- JPEG or PDF renamed `.xlsx`, old `.xls` renamed `.xlsx`, a docx, an xlsx renamed `.csv` (read as xlsx), HTML renamed `.csv` -> the right refusal or path.
- over 5 MB -> 413 before the body is read; no session -> 401 before the body.
- cells `=HYPERLINK(...)`, `+cmd|...`, `-2+3`, `@SUM(...)`: stored as plain text; in the report and in any file we produce they start with `'`; the template and report open in Excel and LibreOffice with no repair prompt (hand check, noted as such).
- parser timeout -> the worker is killed, 400, the next upload works.

**Rules:**
- for each target: a row the form's op refuses is refused with the **same code** (table-driven, one case per error code of the op).
- **dry run writes nothing**: row counts of every touched table, Checker checks and numbering counters equal before and after.
- **replay**: the same file twice -> second run creates 0; a chunk request sent twice -> same counts; two imports of the same file at once -> one set of records (PG16 concurrent test); the same bordereau twice -> refused; price list twice -> 0 changes.
- **another company**: company B's job id -> 404 on every route and op; options naming B's depot / price list / tender -> `not_found`; a row naming B's customer ICE or article code -> "introuvable"; B's `import_refs` never match.
- **wrong role**: no `data.import` -> 403 before the body; `data.import` without the target's permission -> every row `forbidden_role`, nothing written; wage columns without `wages.edit` -> not offered, and refused if forced; shop session -> 403; MCP -> no tool.
- **pack off**: `tender_lines` and `site_opening_stock` -> `pack_off` on upload, template, check, run, and absent from `imports.targets` / `imports.list`; other targets unchanged (cases in `construction-pack.test.ts`).
- **PIN**: `run` without a fresh PIN -> 401 `pin_required`, nothing written; with it -> runs. Opening invoices: wrong typed total -> `totals_mismatch`, nothing written; one bad row -> nothing written.
- **plan**: read-only or blocked company -> refused at upload.
- **personal data**: after an employees import with errors, no log line, no report cell, no result row holds a full CIN (the test greps); cells are gone when the job ends and after `purge-imports`.
- **registry meta-test** still passes (no SQL outside the registry); `setup-ops.test.ts` covers the new ops for every template role.
- **web**: mapping suggestions, required-field block, progress, resume after reload, PIN prompt mid-import, error filter; e2e on Clients with a 300-row file.
- All suites on PGlite and Postgres 16; `tsc` clean; `npm audit` clean for `api/`.

## 8. Slices, in build order

| # | Slice | Done when | Stop |
|---|---|---|---|
| S0 | Install `read-excel-file@9.3.14` (command of D1); `xlsx-safe.ts`, `xlsx-read.ts`, worker, `xlsx-write.ts`, `safeCell`; shared parsers moved to `contract/src/imports/` | malicious-file tests green; lock matches the list in D1 | **REVIEW STOP 1 — security** (Sonnet review + Fable verdict) before anything is reachable from a route |
| S1 | `0195`, jobs / staging / refs functions, `runBatch` in the executor, import ops and routes, purge CLI — with a test-only dummy target | dry-run-writes-nothing, replay, isolation, role, PIN, plan tests green on PG16 | **REVIEW STOP 2 — trust boundary + migration** |
| S2 | T1 Clients / Fournisseurs + template + report | T1 acceptance | |
| S3 | Web: `importTarget` in lists, `ImportScreen`, history | e2e on Clients | **REVIEW STOP 3 — Ali tries it** with a real file on a test company |
| S4 | T2 Articles, T3 Stock d'ouverture, T3b site stock (pack) | acceptance + `pack_off` cases | |
| S5 | T4 opening invoices: two new ops, control total, one-transaction mode | money tests | **REVIEW STOP 4 — money** (builder and checker different agents) |
| S6 | T5 Employés (after Question 2) | personal-data tests | **REVIEW STOP 5 — personal data** |
| S7 | T6 Tarifs, T7 Bordereau (pack) | upsert and replay tests; `pack_off` | |
| S8 | Optional: Odoo CLI imports the shared parsers; `STATUS.md`, `db/README.md` | CLI's 84 tests still green | final Fable verdict before the merge to main |

Each slice on its own branch; no two builders in `api/src/executor.ts` or `contract/src/ops/pack.ts` at once (S1 and S4/S7 touch them in turn).

## 9. Risks

- **`runBatch` is new trust-boundary code.** It must share `runOp`'s gates, not copy them; a drift between the two is the worst bug this feature can have. Mitigation: one shared `enterAsCaller()` used by both, and the table-driven "same code as the form" tests.
- **Dry run by rollback** relies on every op's effects living in the transaction. True today for the ops used (table counters, no real sequences in numbered documents); the builder confirms per target, and the "writes nothing" test is the proof. An item code taken from a real sequence would only leave a gap in `IT-nnnn`.
- **Worker thread under `tsx` and vitest**: to prove in S0; fallback is a plain `.mjs` worker file.
- **Our own xlsx writer**: Excel is strict; a wrong byte gives a "repair" prompt. Mitigation: read-back test plus a hand check in Excel and LibreOffice. Fallback (needs Ali's yes, a second small install): `write-excel-file` 4.1.1, same author, MIT.
- **Library bus factor**: one maintainer. Contained by the pin, the sanitiser in front, and the one-file wrapper.
- **Checker flood**: 3 000 imported partners = 3 000 checks waiting (the Odoo practice load made ~500). Same rule as the form, but heavy. [Question 6]
- **Excel habits**: ICE and phone as numbers, dates as text, amounts with thousands separators. Covered by the parsers and by Text-formatted template columns; still the first source of support questions.
- **Staging holds personal data for up to 24 h**: under RLS, author only, purged; never on disk, never in logs.
- **`stock.post` is not replay-safe on its own**: outside the import (a double click on the form) nothing changed; inside, the `import_refs` key protects it.
- **Cost**: 0 MAD. No service, no monthly fee, one npm package (7 with its dependencies).

## 10. Questions for Ali

1. **Who may import?** Default: a new right "Importer des données", held by the owner and the Admin role; you can tick it for other roles. (Alternative: anyone who may create the record on the screen.)
2. **Employees without a photo.** The database refuses an employee without a face photo, and a file has none. Default: imported employees get one neutral grey silhouette (a real image file, so no rule changes), shown as "photo à prendre" until someone takes the picture. (Alternative: no employee import until photos exist.)
3. **Opening invoices and the Checker.** Default: no check per invoice (as the Odoo import did), but PIN + typed control total + the rights `sales.post` / `purchases.post`. (Alternative: every opening invoice waits for the Checker.)
4. **RC number.** Customers and suppliers have no RC field today, on the screen either. Default: not imported in v1; the column is reported as "non importée". (Alternative: add RC to the forms and the import, migration 0197, about half a day.)
5. **Opening stock by lot** (food wholesalers). Default: not in v1; articles followed by lot are refused with a clear message. (Alternative: a small new op to create lots, then import them.)
6. **Checker flood after a big partner import.** Default: nothing special in v1, the Checker approves as usual. (Alternative later: "approve all from this import" for the owner, with PIN.)
7. **Updating existing records from a file.** Default: never in v1 (existing = skipped), except price lists. Say if you want "mettre à jour" for articles' sale prices.

---

## Sources (checked 2026-11-19)

- npm registry metadata: `registry.npmjs.org/{exceljs,xlsx,read-excel-file,write-excel-file,fflate,jszip,saxen,worker-f,unzipper-esm,graceful-fs,node-int64}` (versions, dates, licences, dependencies, sizes, integrity).
- npm advisory API `registry.npmjs.org/-/npm/v1/security/advisories/bulk`: GHSA-4r6h-8v6p-xvw6 and GHSA-5pgg-2g8v-p4x9 (xlsx), GHSA-px8p-9vwx-vf98 (fflate < 0.8.3), GHSA-52f5-9888-hmc6 and GHSA-ph9p-34f9-6g65 (tmp), GHSA-w5hq-g745-h8pq (uuid < 11.1.1); none for read-excel-file 9.3.14 and its resolved dependencies.
- read-excel-file 9.3.14 `README.md` and `CHANGELOG.md` (via cdn.jsdelivr.net), GitLab project `catamphetamine/read-excel-file`; GitHub API `exceljs/exceljs`; npm download counts API.
- Not verified by running: the library's behaviour on our fixtures, worker threads under `tsx`, Excel opening our generated files. These are S0 acceptance items.

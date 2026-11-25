# L4 — Exports: CSV, Excel, PDF reports, accountant file (migration 0600 only)

Read against `origin/main` on 2026-11-25. Fixes BUG-004/005, UX-007, UX-028.

## Goal
Every list has a working "Exporter" (Excel or CSV) that gives exactly the filtered rows the person is allowed to see. The three accounting reports print to PDF. The accountant gets one workbook for a period.

## What exists today (reuse)
- Every list is a `ListViewDef` (`web/src/views/list/types.ts`) over one list op taking a `ListQuery` (filters, search, sort, offset, limit ≤ 80). 31 list ops. The Actions menu already draws a disabled "Exporter" (`ListView.tsx`).
- In-house xlsx writer `api/src/imports/xlsx-write.ts` (`safeCell` neutralises formulas). `pdfkit` + Arabic shaping in `api/src/pdf/` (import only, do not edit).
- Report ops: `receivables.aging`, `payables.aging`, `vat.summary`, and the customer statement op used by `releve.tsx`.

## Library choice
| Option | Cost | Upkeep | Fit |
|---|---|---|---|
| **A. Own writer, extended (recommended)** | 0, no install | ours, ~300 lines | same code path as imports, formula-safe already |
| B. `exceljs` | free, large dependency | third party | streaming writer, more than we need |
| C. SheetJS | free | third party, distributed outside npm | new supply-chain question |

A needs no install, so no approval. B and C were not re-checked on their official sites today; check before ever switching.

## Design
1. **One server route per kind**, all in `api/src/export/`:
   - `POST /v1/export/list` `{ op, query, format: 'xlsx'|'csv', lang: 'fr'|'ar' }`
   - `POST /v1/export/report` `{ report: 'aged_customers'|'aged_suppliers'|'customer_statement'|'tax_report', params, format: 'pdf'|'xlsx', lang }`
   - `POST /v1/export/accountant` `{ from, to, lang }` → one xlsx.
2. **No new data path.** The route runs the SAME registered op through the executor with the caller's session, so permissions, row security, plan and pack gates apply as on screen. It loops pages inside one READ ONLY, REPEATABLE READ transaction (one consistent snapshot), with the op's sort.
3. **Column definitions on the server**: `api/src/export/lists/<app>.ts`, one entry per list op: columns `{ id, fr, ar, type, get(row), needs? }`. Types: text, code (kept as text: ICE, phone, references), int, qty, money, date, datetime, enum (labels FR + AR). A column with `needs` is left out when the caller lacks the right. A meta test fails if a list op has neither a definition nor an explicit "not exportable" reason.
4. **Limits**: 50,000 rows per export; more → 413 `export_too_large` ("filtrez davantage"). 10 exports per minute per user, one at a time per session.
5. **CSV**: streamed row by row. UTF-8 with BOM, `;` separator, decimal comma, dates `dd/mm/yyyy`, every text through `safeCell`.
6. **Excel**: new `api/src/export/xlsx.ts` (own writer with styles + deflate from `node:zlib`). Money = number cell in dirhams, format `#,##0.00`, written from integer centimes without float maths. Quantity = number, up to 3 decimals. Dates = real Excel dates. Codes = text cells. Header bold and frozen, autofilter, totals row for money columns as a live `SUBTOTAL` formula. AR: Arabic headers, sheet right-to-left, Western digits. Built in memory per file (measured target: 20,000 rows × 15 columns under 200 MB and 30 s).
7. **PDF reports**: A4 (aged balance landscape). Header: company name, ICE, IF, RC, report title, period, "généré le … par …", page x / y. Same figures as the screen (the same op), totals row. Tax report keeps the footer "document de travail, pas une déclaration". FR and AR (existing shaping).
8. **Accountant workbook**, one sheet each: customer invoices, credit notes, customer payments, supplier bills, supplier payments, expenses, tax report rows, aged customers and aged suppliers at `to`, customers and suppliers with ICE/IF. Plus a "Lisez-moi" sheet (company, period, who, when, row counts). Needs `vat.view` + `payments.view` + `supplier_payments.view`, else 403. **PIN step-up** (one file holds the whole books).
9. **Audit**: every export writes one row (who, when, kind, op/report, filters, format, row count).

## Data model
- **0600** `export_log` (id, company_id, user_id, created_at, kind, target, params jsonb, format, lang, row_count; RLS company + `audit.view`, append-only) and `app.log_export(...)` (definer). Nothing else.

## Permissions summary
| Export | Right | PIN |
|---|---|---|
| List | the list op's own right | no |
| Report | the report op's own right | no |
| Accountant workbook | vat.view + payments.view + supplier_payments.view | **yes** |

## Screens (FR + AR, 375 + 1440)
- List: "Exporter" in the Actions menu opens a small dialog: Excel or CSV, "colonnes affichées" or "toutes". Shows the row count, a spinner, then the browser download. Over the limit: clear message. Phone: same dialog full width, in the "…" menu.
- Reports (Balance âgée, Relevé client, Rapport de taxes): two buttons "PDF" and "Excel" next to the period.
- Comptabilité → Rapports: card "Dossier comptable" with period picker and one button.
- File names: `mosaid-<list>-<yyyy-mm-dd>.xlsx`. No company name in the URL.

## Files this lane owns
`api/src/export/**`, `api/test/export-*.test.ts`, `db/migrations/0600`, `db/test/export-log.test.ts`, `web/src/views/list/ListView.tsx` (the Exporter menu item only), new `web/src/views/list/ExportDialog.tsx`, new `web/src/views/export/**`, `web/src/apps/comptabilite/rapports.tsx` and `releve.tsx` (export buttons only), `web/src/i18n/{fr,ar}/views.json`, `web/e2e/export.spec.ts`. Not: `api/src/imports/**`, `api/src/pdf/**`, any registry or contract op file, any `apps/*` list definition.

## Lead changes needed first
1. `api/src/server.ts`: register `registerExportRoutes` (lead adds the line and an empty module).
2. Error codes `export_too_large`, `export_unavailable` in `contract/src/errors.ts`.
3. An executor entry point for "run this registered op with these raw parameters inside my transaction", if `runOp` cannot be reused as is (it parses `limit ≤ 80`).
4. `compta.json` texts for the report buttons (or move them to `views.json`, lane-owned).
5. `web/e2e/mock-api.ts`: the three routes.

## Tests
- **api**: for each of the 31 list ops, export rows = the op's rows for the same query (ids and order), with a filter and a search; a role without the right gets 403 and no file; a column behind `needs` is absent for that role; other company's data never appears; 20,000 seeded rows export in time and memory target; 50,001 → 413; cell `=1+1` and `@cmd` exported as text; ICE `001234567000089` keeps its zeros; money cell is numeric and equals centimes / 100 exactly (test 0.01, 23 665 435,54, negative); xlsx opens with `read-excel-file` and types are number/date; CSV has BOM and `;`; AR headers present and sheet RTL; accountant workbook without PIN → 401, with → all sheets; each export writes one `export_log` row; rate limit.
- **PDF**: page count, totals equal the op's totals, FR and AR render, long names wrap.
- **web unit**: dialog states, query passed unchanged, download triggered, error message.
- **Playwright** (375 + 1440, FR + AR): export from Factures clients with a filter; PDF from Balance âgée.

## Done when
Every list exports; a seller cannot export what he cannot list; 20,000 rows work; Excel sums a money column without conversion; accountant file opens in Excel and LibreOffice; all tests green.

## Risks
- **Speed**: 20,000 rows = 250 pages of 80, each page also computing totals. If over 30 s, use lead change 3 with pages of 1,000. Measure first.
- Column definitions duplicate the web columns; the meta test limits drift, a new list still needs both.
- Vérification, kanban, pivot and the future ledger screens are not `ListView`: no export in this lane (ledger exports come after L6, through `/v1/export/report`).
- Exports are the easiest way to walk out with the customer file: the log is the control. Decide later if list exports above N rows need a PIN.

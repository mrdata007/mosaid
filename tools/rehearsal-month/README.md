# Gate #7 — Simulated-Month VAT Recount & Live-Formula Excel Report

Deterministic end-to-end rehearsal month (**March 2026**) for Mosaid R6 Gate #7. Runs a realistic Moroccan SME month for the synthetic company **« Atelier Répétition SARL »** (HT mode, ledger live from `2026-01-01`, `vatRegime: 'encaissement'`, valid mod-97 synthetic ICE `009999999000012`), recomputes every VAT figure in **pure TypeScript with zero imports from Mosaid's VAT or ledger calculators**, asserts **0 centimes difference** against both `vat.summary(2026, 3)` and `ledger.vat_return(2026, 3)`, and generates an auditable `.xlsx` workbook with live Excel formulas for Ali and/or an accountant to review and sign.

## Files

- `scenario.ts` — Seeded, deterministic March 2026 synthetic dataset (mod-97 validated synthetic ICEs, B2B + Particulier customers, suppliers, 20%/10%/0% Art. 92 items, opening stock, opening items settled in March, sales, credit notes, cheques/deposits/bounces, PO → receipt → bills, cash bill exceeding CGI Art. 106 5 000 DH/day cap, cash expense, stock transfer & scrap, March 2026 payroll run).
- `recount.ts` — Independent pure-TypeScript arithmetic recomputation using exact `BigInt` half-away-from-zero rounding (`roundHalfAwayFromZero`) and EN 16931 BR-CO-17 per-rate VAT rounding. Zero imports from `api/`, `db/`, or `contract/`.
- `xlsx-report.ts` — Live-formula `.xlsx` workbook builder reusing `api/src/export/zip.ts` (zero extra npm dependencies) with 4 sheets:
  1. `Synthese_TVA` — Live cross-sheet reconciliation (`SUM`, `SUMIFS`, `ROUND`, `MAX`, `IF`, `COUNTIF`) against Mosaid API figures with `=0` diff checks and a signature block for Ali / Expert-Comptable.
  2. `Ventes_TTC_TVA` — Sales invoices, credit notes, draft (excluded), and customer opening item (excluded) with live line and `SUMIF` total formulas.
  3. `Achats_Depenses_TVA` — Supplier bills, cash expense, and supplier opening item (excluded) with live line and `SUMIF` total formulas.
  4. `Encaissements_Decaissements` — Every settlement event (transfers, cash, cleared/portfolio/bounced cheques, credit-note reversals, opening settlements, and CGI Art. 106 cash-cap split into deductible vs lost VAT) with live formulas.
- `run.ts` — Runner & CLI entrypoint supporting both `--in-process` (boots PGlite + Fastify locally) and `--target http://...` with hard live-host and synthetic-company guards.

## Scenario Summary (March 2026, Synthetic Data Only)

| Area | Operations Exercised |
|---|---|
| **Company & Ledger** | Atelier Répétition SARL, ICE `009999999000012` (mod-97 valid test), HT/HT mode, ledger live `2026-01-01`, `encaissement`. |
| **Opening Items (`kind='opening'`)** | Customer opening `1 800.00 DH` + Supplier opening `1 400.00 DH`, both settled in March → **0.00 DH VAT impact** (reported separately in `openingSettled`). |
| **Sales & Discounts** | `INV-1` (Quote → Order → Delivery Note → Invoice, 20%/10%/0% Art. 92, 6% line discount, full transfer); `INV-2` (Quote → Order → Invoice, 20%/10% with `+1 c` per-rate VAT rounding, partial multi-rate transfer); `INV-3` (Particulier cash sale); `INV-4` (cheque → `REM-` deposit → cleared); `INV-5` (cheque deposited still in portfolio → 0 cash VAT); `INV-6` (cheque deposited → bounced `impayé` → 0 cash VAT); `INV-DRAFT` (draft → excluded). |
| **Credit Notes** | `AV-1` on `INV-3` (`returnTo: 'stock'`, restores +1 unit and reverses collected VAT); `AV-2` on `INV-4` (commercial allowance, no stock return, reverses collected VAT). |
| **Purchases & Cash Cap** | `PO-1` → Receipt `BRF` (stock in + CMUP update) → `BILL-1` (full transfer 20%); `BILL-2` (50% partial transfer 10%); `BILL-3` (unpaid 20% → 0 cash VAT); `BILL-4` (cash `6 000.00 DH` > CGI Art. 106 `5 000 DH/day` cap → `833.33 DH` deductible + `166.67 DH` lost); `EXP-1` (cash expense `360.00 DH` TTC / `60.00 DH` VAT 20%). |
| **Stock & Payroll** | Opening stock, PO receipt CMUP, internal transfer `WH1 → WH2`, scrap to damaged store, and full March 2026 monthly payroll run (`PAIE-2026-0001`, 2 employees, `valide`). |

## Usage

### 1. Run automated verification test (recommended)

```bash
cd api
npx vitest run test/rehearsal-month-vat.test.ts
```

### 2. Generate the JSON, Markdown, and `.xlsx` reports in-process (no external server needed)

```bash
cd api
npx tsx ../tools/rehearsal-month/run.ts --in-process --out ../rehearsal-out
```

This writes:
- `rehearsal-out/rehearsal-vat-2026-03.xlsx`
- `rehearsal-out/rehearsal-vat-2026-03.md`
- `rehearsal-out/rehearsal-vat-2026-03.json`

### 3. Run against a local HTTP server target

```bash
cd api
npx tsx ../tools/rehearsal-month/run.ts \
  --target http://127.0.0.1:4395 \
  --token "$REHEARSAL_TOKEN" \
  --expense-id "$PROPOSED_EXPENSE_UUID" \
  --expense-category-id "$MAPPED_EXPENSE_CATEGORY_UUID" \
  --out ../rehearsal-out
```

### Safety Guards

- Production hosts (`mosaid.ma`, `*.mosaid.ma`, production IP, IPv4-mapped IPv6, and any DNS alias resolving to them via `tools/r4-target.ts`) are **unconditionally refused** — even when `--allow-rehearsal-company` is passed.
- Non-loopback throwaway rehearsal hostnames require `--allow-rehearsal-company` (raw non-loopback IP literals are always refused).
- Before any write occurs, the runner reads `me.company`, `company.legal_get`, `invoices.list`, and `bills.list` and verifies:
  1. Approved synthetic rehearsal company name (never loose substrings such as `test` that match real firms like *Géotest* / *Labotest* / *Batitest*) **and** a valid mod-97 synthetic ICE starting with `00999999`.
  2. Zero existing posted invoices and zero existing confirmed supplier bills.
  3. Cash-expense prerequisites (`prepareCashExpense` hook or `--expense-id` + `--expense-category-id`) are present upfront so no partial writes can ever happen.

## How Ali / an Accountant Signs Off the `.xlsx` Recount

1. Open `rehearsal-vat-2026-03.xlsx` in Microsoft Excel or LibreOffice Calc (the workbook sets `fullCalcOnLoad="1"` so every formula recalculates automatically on open).
2. Inspect `Ventes_TTC_TVA`, `Achats_Depenses_TVA`, and `Encaissements_Decaissements` to verify line-level HT, per-rate VAT rounding, partial pro-rata allocations, portfolio/bounced cheque exclusions, opening-item exclusions, and the CGI Art. 106 5 000 DH/day cash cap.
3. On `Synthese_TVA`, confirm cell `F4` displays `VALIDE - 0,00 DH ECART` and every row in column `E` (`Écart (DH)`) equals `0.00` with status `OK`.
4. Complete section **C. VALIDATION & SIGNATURE — R6 GATE #7** with name, date, verdict, and signature/stamp, then archive the signed workbook alongside the Gate #7 release record.

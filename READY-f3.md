# READY F3 — UBL invoice and credit-note discounts

| Branch | Reviewed implementation | Based on main | Migrations |
| --- | --- | --- | --- |
| `codex/f3-einvoice-discounts` | `91351d0d` | `2e1c1749` | None |

## What changed

The pure UBL generator emits line allowances and document allowances from frozen centime amounts. It verifies gross line price, quantity and line net, checks document allowances against each VAT base, and reconciles tax subtotals and payable to the posted totals. Exempt and zero-rated amounts retain their separate tax categories.

## Verification

Updated `api/test/einvoice.ubl.test.ts` covers line-only, document-only and combined discounts at two VAT rates for invoices and credit notes. It covers combined and separate 0% subtotals, rejects category misallocations and validates accepted XML with the existing xmllint-wasm UBL 2.1 schemas. Full runs used synthetic data and a disposable local PostgreSQL 16.16 server. Counts below show the original run and total tests collected.

| Engine | Contract | Database | API |
| --- | --- | --- | --- |
| PGlite | 228 passed / 228 | 1 failed, 2059 passed, 40 skipped / 2100 | 2 failed, 1863 passed, 11 skipped / 1876 |
| PostgreSQL 16.16 | 228 passed / 228 | 2099 passed, 1 skipped / 2100 | 2 failed, 1872 passed, 2 skipped / 1876 |

Web Vitest ran once on this branch independently of the database engine and reported 4 failed, 1970 passed, 1 skipped / 1975. Contract, database, API and web typechecks passed, along with web lint.

The two API failures on each engine and four web failures were the known Casablanca date fixtures, since corrected on main at `580692c1`. The PGlite database run had one newest-first ordering failure in `db/test/ai-knowledge.test.ts`. The complete file passed 15/15 on an isolated rerun. F3’s database source and tests are identical to the base. PostgreSQL 16 passed that file in the full run.

These full results cover the corrected implementation at `91351d0d`. The integrated checkpoint `8f9a2eb1` has identical application code and tests. Its earlier verification record is preserved in [BLOCKED-f3.md](docs/handoff/accounting-ext/BLOCKED-f3.md).

## Astra’s review

SHIP for the lead’s independent review. Astra found that matching only the 0% rate could debit the wrong category. Sol corrected both separate-category and single-subtotal inputs. Astra verified that a 100-centime exempt allowance on exempt and zero-rated bases of 1,000 each produces 900 exempt and 1,000 zero-rated. All 53 UBL tests passed on the reviewed implementation, including invoice and credit-note XSD validation.

## Risk and open items

Production wiring awaits the DGI specification. The future adapter needs the frozen gross unit prices, line allowances and document allowance shares by tax rate and category. The invoice tables do not currently store all those inputs.

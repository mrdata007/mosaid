# BLOCKED F3 — UBL e-invoice discounts

| Item | Value |
|---|---|
| Branch | `codex/f3-einvoice-discounts` |
| Implementation | `8c3af67f` |
| Reviewed implementation and final discount tests | `ce067e67` |
| Source base and test tree | `2e1c1749` |
| Migrations | None |

The generator emits line discounts as UBL 2.1 allowances and uses the gross HT unit price for a discounted line's UBL price. The stored line HT stays net of the line allowance. At document level, each allowance carries its VAT rate and category. The sum of net lines less document allowances equals the posted HT. Each rate's taxable base, the sum of posted VAT subtotals, and the payable total reconcile to the centime. Inconsistent amounts are refused.

The existing `xmllint-wasm` dependency validated the output against the repository's OASIS Invoice and CreditNote schemas. All 43 UBL tests passed, including the new line-only, document-only, two-rate combined invoice and credit-note, mixed exempt and zero-rated credit-note, and inconsistent input cases. The requested invoice tests failed against the original generator before implementation.

## Tests

| Package and engine | Passed | Failed | Skipped | Total |
|---|---:|---:|---:|---:|
| Contract, engine-independent | 228 | 0 | 0 | 228 |
| API, PGlite | 1,824 | 2 | 40 | 1,866 |
| API, PostgreSQL 16 | 1,860 | 4 | 2 | 1,866 |
| DB, PGlite | 2,059 | 1 | 40 | 2,100 |
| DB, PostgreSQL 16 | 2,091 | 5 | 4 | 2,100 |

API type checking and web lint passed. The web package has no F3 changes. All database tests used fake data in local test databases. The PostgreSQL version was 16.16.

## Review and blockers

Astra reviewed the implementation and requested the mixed-rate credit-note case. The case was added and passed with exact totals and the existing CreditNote schema.

The full-suite gate is blocked by baseline failures in the existing suites. The F3 diff at the tested commit consists of the generator, its types and exports, and its UBL test file.

- **API, PGlite.** The Casablanca date expectations failed in `admin-demo-ai.test.ts` and `voice-chat-prompt.test.ts`. The `password-login.test.ts` setup hook timed out in the full run and its standalone rerun passed 29 with one engine-conditional skip.
- **API, PostgreSQL 16.** The same Casablanca date assertions failed. The 150-line import test timed out at 30 seconds, then the next stale-PIN test got `import_busy` while the earlier work was still pending. Running `imports-openings.test.ts` by itself reproduced both results. A diagnostic run with a 120-second test timeout passed all 18.
- **DB, PGlite.** The standalone `marches-reco.test.ts` rerun passed 38/39 with a best time of 949 ms against the 500 ms limit.
- **DB, PostgreSQL 16.** `projects-site-visibility.test.ts` crossed its 300 ms limit in the full run, then passed 16/16 standalone. The `marches-reco.test.ts` standalone rerun passed 38/39 with a best time of 852 ms against the 500 ms limit. `money-a3b.test.ts` standalone passed 16/18 with both 10,000-document benchmarks above their limits. `permission-matrix.test.ts` standalone recorded 15 passing tests, three skips, one 120-second timeout and a follow-on suite error reading the companies table.

## Future wiring

The invoice tables do not store these discount inputs. A future adapter must have the frozen gross HT unit price, the exact line allowance amount, and the posted document allowance shares by VAT rate and category. It also needs the posted VAT bases and amounts after discount. The generator uses those amounts directly. Production wiring awaits the DGI specification.

# Marchés publics — PV history and BPDE costing

Mosaid returns a proposed HT offer for review. The principal can import the reviewed lines into an open tender through the existing `tender_lines.import` operation. Generating a package has no effect on that tender, stock quantities or accounting entries.

## Architecture

| Responsibility | Existing Mosaid implementation | Extension |
| --- | --- | --- |
| Tender, lots, bid review and totals | `db/migrations/0068_tenders.sql`, `api/src/registry/tenders.ts` | `api/src/marches/worker/optimizer.py` produces centime unit prices. Migration 0280 verifies the target tender's HT/TTC basis under the existing tender lock before importing |
| PMMP notices | `api/src/notices/fetcher.ts`, `list.ts`, `pager.ts`, `0135_tender_notices.sql` | `notices/pv.ts` and `cli/import-pv.ts` discover results, archive original bytes and publish a consistent set of exhibits per consultation |
| Market history | Existing notice key and importer role | `0280_tender_pv.sql` stores immutable archives, lots and corrected bids. `marches/audit.ts` computes the rational rank and `priors.ts` fits the market parameters |
| Document reading | `api/src/ai/tender-read.ts` supports the existing assisted reading flow | `marches/worker/layout.py`, `cps_parser.py` and `pv.py` recover evidence from PDF or HTML. BPDE rows carry one-based original pages and top-left PDF rectangles in points |
| SKU and CMUP | `item_cmup` in `0006_stock.sql`, `item_unit_conversions`, confirmed supplier invoice lines and the company cost basis | `marches/routes.ts` reads a tenant-scoped snapshot. `worker/sku_matcher.py` ranks descriptions and historical aliases, checks technical specifications, converts units and prices from live stock |
| Fiscal controls and UBL | `0016_vat.sql`, `0029_invoices.sql`, the invoice Checker, the UBL 2.1 generator and its discount handling | Invoice draft operations and the sales form preserve the exemption reference. `api/src/einvoice/ubl.ts` emits the corresponding legal ground on each exempt line and subtotal of invoices and credit notes |

The CGNC chart and posting rules for deductible VAT on fixed assets (34551), deductible VAT on expenses (34552) and VAT withheld at source (34581) are in migrations 0301 and 0302 on the repository's separate `claude/ledger-vat-fix` branch. This feature records estimates and calls existing stock and invoice functions. Ledger rollout remains with that accounting branch.

## API

Use a Mosaid session and the construction pack. Costing also requires permission to manage tenders and see stock valuations. Both the native `/v1` prefix and the public `/api/v1` prefix work.

| Request | Input | Result |
| --- | --- | --- |
| `POST /api/v1/pmmp/ingest-pv` | Raw `text/html` or `application/pdf` with consultation identifiers in the query, or JSON carrying `html` and the same metadata | Company-scoped archive ID, SHA-256, parsed lots, audit and refreshed priors for the first lot |
| `GET /api/v1/pmmp/priors` | `category`, `orgAcronyme`, `regionCode`, `estimateHt` | Expected turnout, mean and standard deviation of admitted bid ratios, observed rejection rates and sample/precision diagnostics at four levels |
| `POST /api/v1/tenders/auto-cost-cps` | Raw PDF with the same market parameters. Optional `minMarginBp`, `vatRateBp` and `awardMethod` | Compliance clauses, PDF evidence, proposed matches, review issues, priors and, when feasible, modeled win probability, bid total and importable unit prices |

The consultation key accepts `portalUrl` or `refConsultation` together with `orgAcronyme`. Upload metadata can supply the buyer, region, opening date, category and an explicitly HT estimate. Decimal MAD amounts use strings, such as `"1 245 600,50 DH HT"`. Accounting values use integer centimes. When an exhibit omits its tax basis, supply a verified `amountBasis`. TTC values also need a verified VAT rate in basis points. Quantities retain up to three decimal places, as required by the existing tender schema.

The existing public notice importer's settings govern the CLI. With `DATABASE_NOTICE_URL` and `NOTICE_RAW_DIR` configured, use `npm --prefix api run import-pv -- --org=q1s --ref=979488`, `--url=...` or `--batch`. The batch command reads the configured list using its existing PRADO pager and session. Portal refusals stop fetching. A missing published PV is recorded as such. Malformed exhibits leave their raw bytes on disk and the batch reports their consultation keys. Only the importer can publish shared history. A company's uploaded correction takes precedence for that company. Replaying an older exhibit never makes it current again.

## Reading a result

The audit uses the corrected total where available. It calculates `P = (E + mean(retained offers)) / 2` and compares unrounded amounts. A disagreement with the official winner is recorded as a divergence. Establishment in Morocco may be unknown. The Article 147 comparison is available when the documented establishment and ranking distinguish the applicable arithmetic. The audit does not infer the commission's reason. Explicit study scoring, lowest-markup or life-cycle award methods require separate review. The corresponding records do not train the price-reference model. [Décret 2-22-431, arts. 43, 44 and 147](https://oecrsk.ma/docs/ressources_div/Decret_marches_publics_n_2_22_431_du_09_03_2023_Fr.pdf)

The fitter counts distinct consultations. It pools disjoint category, region, buyer and estimate-bucket evidence with method-of-moments prior weights. Where the data cannot identify a weight it uses eight equivalent prior tenders and reports it. Financial admission excludes technical rejections, excessive or abnormally low bids and retained bids outside the applicable bounds. Turnout includes all observed bidders. The simulator thins turnout by the observed admission rate.

The seeded Monte Carlo stage compares expected gross profit on a finite grid. It uses a Poisson turnout model, bounded normal rival ratios and equal chances for tied bids. The second stage uses an integer-constrained linear program and verifies the database's line-rounding rule with exact integer arithmetic. The chosen offer is the best feasible candidate on that grid. The package reports the seed, simulation count and candidate count. A missing cost, unresolved line, absent market history or infeasible allocation yields `review_required`. The offer, VAT rate and flagged principal unit prices remain subject to human review.

## Worker and match calibration

Install the API, contract and database test dependencies with their usual `npm ci` commands and install the worker with `python -m pip install '.[test]'`. Set `MARCHES_PYTHON` to that interpreter for local API runs. The Dockerfiles preload Docling layout and table models plus French and Arabic Tesseract data. The lean build option `MARCHES_LAYOUT=0` supports vector PDFs. A document requiring an unavailable layout engine gets an explicit error.

Reviewers can evaluate proposed candidates using the returned `retrievalScore`, source rectangle and proposed item ID. To calibrate a tenant, provide held-out pairs of retrieval score and the human-confirmed correctness boolean in `MARCHES_CALIBRATION_DIR/<company UUID>.json`. Include accepted and rejected candidates from the same catalogue and encoder. Isotonic regression maps retrieval scores to confidence. Scores of at least 0.85 can select a SKU. Scores from 0.60 through 0.8499 propose it for review. Missing calibration, ambiguous specifications, missing provenance or an unverified cost basis withhold the price. Explicit technical conflicts score below 0.40.

The offline embedding provider uses deterministic character TF-IDF and SVD. Set `MARCHES_EMBEDDING_MODEL` to an installed multilingual model directory for local multilingual inference. The image option `MARCHES_VECTORS=1` installs support for it. Deployments with a pgvector catalogue index can also set `MARCHES_VECTOR_MODEL_ID` and expose the index as a tenant-filtered view named `app.marches_catalog_vectors(company_id, item_id, model_id, designation, embedding)`, readable by `app_user`. Index each normalized catalogue name and confirmed invoice alias using the same encoder. A missing designation or index is reported explicitly. The document worker receives the current company's vectors and never opens a database connection.

Run `python -m pytest -v` from the repository root. The suite drives the native audit, fitter and Fastify endpoint alongside the Python document and solver tests. Mosaid's original Vitest suites continue to cover its TypeScript and SQL packages on PGlite and PostgreSQL 16.

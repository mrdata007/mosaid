# Procurement intelligence

Fastify authenticates users, checks the Marchés plan and permissions, and records verified PV evidence in PostgreSQL. The private Python API computes previews from a read-only database login. Sales confirmation and UBL generation run in Mosaid.

## Running the service

Compose embeds `ERP_PROCUREMENT_PASSWORD` directly in the database URL. Use URL-unreserved characters, for example the output of `openssl rand -hex 32`. Generate `PROCUREMENT_INTERNAL_KEY` independently. Enable the `procurement` Compose profile. Fresh database initialization and the production roles step provision the reader. For an existing development database, apply `deploy/roles.sql`, then run `deploy/procurement-reader-login.sql` as the cluster administrator with the password in `ERP_PROCUREMENT_PASSWORD`. Run the normal Mosaid migrations before starting the service.

## Fastify routes

| Method and path | Input or result |
|---|---|
| POST `/tenders/ingest-pv-file` | PDF, DOCX, DOC or HTML body up to 12 MiB. The service reads the file signature and uses French/Arabic Tesseract for image pages. Query parameters include `clientEventId`, `noticeId` and `lot`. The notice supplies the published estimate and category. For a standalone upload, supply `ref_consultation`, `org_acronyme` and any missing `estimate`, `basis`, `category`, `award_date` or `region`. |
| POST `/api/v1/pmmp/ingest-pv` | A required uploaded `pv`, optional uploaded `notice`, consultation identity and `clientEventId`. The result includes the custody digest, revision identity and Art. 44 verification. |
| GET `/api/v1/pmmp/priors` | Optional hierarchy filters and `as_of`. Verified lots visible to the company contribute to the priors. |
| POST `/api/v1/tenders/auto-cost-cps` | A fiscal date, CPS and optional separate BPDE. Matches return native item IDs and dated HT costs. |
| POST `/api/v1/tenders/optimize-bid` | A tender estimate and its lines. Specify native `inventory_sku` IDs or explicit non-stock costs. Monetary inputs accept decimal strings in MAD. Each request prices one lot. |
| GET `/v1/invoices/:id/ubl` | Offline XSD-validated XML for a posted invoice or credit note. The response identifies local validation. |

PV import, bid optimization, auto-costing and fitting priors require full Marchés access and the construction pack. The existing permissions for reading tenders, managing PVs and viewing stock values still apply. Downgraded companies can read and export existing tender records through their usual routes.

PI receives user, device and company identity from Fastify. Only the dedicated notice importer contacts the public portal. `PMMP_PROXY_URL` selects one approved egress for that importer. A refusal ends the import. The file workflow continues to work offline.

## Verification

Install `.[test]` in a Python 3.12 environment and run `npm run test:procurement` at the repository root. With `TEST_DATABASE_URL` pointing at a disposable PostgreSQL 16 cluster, `npm run test:procurement:integration` exercises Fastify, a real Python process and a restricted database login. `PI_PYTHON` selects the Python executable for that integration test.

## Archived PV verification

The CI procurement job checks out the research archive at `90a25bcd5400a23241ba09adf48dcbfd5427e899` and replays all 100 entries. The original exhibits stay on the research branch. With Tesseract (French and Arabic) and antiword installed, run `python -m procurement.replay /path/to/manifest.jsonl --output pv-replay.json`. The report records the original SHA-256, the outcome of each lot and any Article 44 comparison. A decision requires an explicit unsuccessful outcome or an award supported by an amount or matching financial row. Partial documents carry usable rows or a mixture of resolved and unresolved lots. The replay never inserts training data.

Astra assigned 0540 for procurement, 0542 for UBL reads and 0543 for sales-document exemption evidence. All companies enter the article and supporting reference on each exempt sales line before confirmation. Credits inherit the issued line evidence. The accounting module consumes those facts when its posting rules apply.

For an issued 0% line predating 0543, UBL preserves a recorded exemption note as category `E` with the original reason. A line with no evidence uses category `Z` with a zero VAT amount. Both cases omit the exemption reason code when the issued line has no structured CGI article. XML validation uses the local OASIS UBL 2.1 schemas.

## Pinned dependencies

`requirements.txt` (runtime) and `requirements-test.txt` (runtime + test tools) are locks: every package at one exact
version with its SHA-256 hashes, for Python 3.12 on Linux. The Docker image and CI install from them with
`pip install --require-hashes`, then add the service itself with `--no-deps`. They are named `requirements.txt` so
Trivy reads them. When you change `dependencies` in `pyproject.toml`, regenerate both (uv, run in this folder):

```
uv pip compile pyproject.toml --python-version 3.12 --python-platform x86_64-unknown-linux-gnu --generate-hashes --no-header -o requirements.txt
uv pip compile pyproject.toml --extra test --python-version 3.12 --python-platform x86_64-unknown-linux-gnu --generate-hashes --no-header -o requirements-test.txt
```

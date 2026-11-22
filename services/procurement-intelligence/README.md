# Procurement intelligence

Fastify authenticates users, checks the Marchés plan and permissions, and records verified PV evidence in PostgreSQL. The private Python API computes previews from a read-only database login. Sales confirmation and UBL generation run in Mosaid.

## Running the service

Set `ERP_PROCUREMENT_PASSWORD` to a URL-safe password and `PROCUREMENT_INTERNAL_KEY` to an independent random secret in the deployment environment. Enable the `procurement` Compose profile. Fresh database initialization and the production roles step provision the reader. For an existing development database, apply `deploy/roles.sql`, then run `deploy/procurement-reader-login.sql` as the cluster administrator with the password in `ERP_PROCUREMENT_PASSWORD`. Run the normal Mosaid migrations before starting the service.

## Fastify routes

| Method and path | Input or result |
|---|---|
| POST `/tenders/ingest-pv-file` | PDF or HTML body up to 12 MiB. Query parameters include `clientEventId`, `noticeId` and `lot`. The notice supplies the published estimate and category. For a standalone upload, supply `ref_consultation`, `org_acronyme` and any missing `estimate`, `basis`, `category`, `award_date` or `region`. |
| POST `/api/v1/pmmp/ingest-pv` | An offline PV, an optional notice and the same replay ID. The result includes the custody digest, revision identity and Art. 44 verification. |
| GET `/api/v1/pmmp/priors` | Optional hierarchy filters and `as_of`. Verified lots visible to the company contribute to the priors. |
| POST `/api/v1/tenders/auto-cost-cps` | A fiscal date, CPS and optional separate BPDE. Matches return native item IDs and dated HT costs. |
| POST `/api/v1/tenders/optimize-bid` | A tender estimate and its lines. Specify native `inventory_sku` IDs or explicit non-stock costs. Monetary inputs accept decimal strings in MAD. Each request prices one lot. |
| GET `/v1/invoices/:id/ubl` | Offline XSD-validated XML for a posted invoice or credit note. The response identifies local validation. |

PI receives user, device and company identity from Fastify. Only the dedicated notice importer contacts the public portal. `PMMP_PROXY_URL` selects one approved egress for that importer. A refusal ends the import. The file workflow continues to work offline.

## Verification

Install `.[test]` in a Python 3.12 environment and run `npm run test:procurement` at the repository root. With `TEST_DATABASE_URL` pointing at a disposable PostgreSQL 16 cluster, `npm run test:procurement:integration` exercises Fastify, a real Python process and a restricted database login. `PI_PYTHON` selects the Python executable for that integration test.

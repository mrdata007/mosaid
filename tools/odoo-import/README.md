# tools/odoo-import — STALE, kept for reference

This command-line loader (Path A) is **out of date**. It stopped at migration 0042 and still has the bugs the
2026-12 Odoo review found: it reads Odoo 17-style types and weights, inserts products with raw SQL, drops sale
prices, costs, categories, barcodes and services, ignores `payment_state` / `state` / currency, and does not
handle credit notes or `l10n_ma` ids.

**The importer is Path B**: the web screen « Importer » and the API, in `api/src/imports/targets/*` with the
column definitions in `contract/src/imports/meta-*.ts`. Use it for every real migration. Odoo 18 rules are
fixed there (product type with `is_storable`, weight in kg, ICE in `company_registry`, `l10n_ma` VAT labels,
lot tracking, open invoices: posted only, MAD only, credit notes refused, `in_payment` still open).

Do not extend this tool. It is not deleted because `api/test/cross-module/chain-05-imports-to-live-ops.test.ts`
still loads `src/` from it. The web importer calls nothing in this folder.

`MAPPING.md` describes the old mapping; it is not the current one.

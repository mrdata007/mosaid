# V8 — Ventes › Configuration: what the database has and lacks (2026-11-18)

Screen ids from the catalogue (`replica/odoo-catalogue/ventes.md`, V-20 … V-29). "Ops" = what the API
serves today. Nothing here adds a table: each "lacks" line needs a data plan (Fable) before a migration.

| Screen | Catalogue | Database / ops today | Gap |
|---|---|---|---|
| Paramètres (Ventes block) | V-20 | `companies.prices_include_vat` (app.set_company_prices_include_vat, company.edit), `invoicing_live`, `invoice_number_format`, VAT rates (`vat.rates` read; app.set_vat_rate exists, no op yet) | Odoo toggles (variants, units on lines, quotation validity, online signature / payment, …) have no column: stub. Ops still to add when the screen is built: `vat.save_rate`, `company.set_prices_include_vat`, `company.set_invoice_format`, `company.set_invoicing_live` (owner) — all existing functions |
| Équipes commerciales | V-21 (and V-06) | none | no sales-team table: stub (plan V4 says so) |
| Modes d'expédition | V-22 | none | no shipping-method table: stub |
| Étiquettes | V-23 | none | no sales tag table (quotes / orders have no tags): stub; would need `sales_tags` + a link table |
| Attributs | V-24 | none (empty in Odoo too) | no product attributes / variants: stub |
| Catégories de produits | V-25 | none for products (only `expense_categories`, for expenses) | no product category: stub (Odoo marks it required on the product form) |
| Fournisseurs de paiement | V-26 | none | online payment providers: drop (plan: "Paiements en ligne = drop") |
| Modes de paiement | V-27 | `payments.method` enum (cash, cheque, transfer, LCN) | fixed in the database, not configurable: read-only from the contract enum |
| Unités de mesure / catégories d'UdM | V-28 | `units`: **`units.list` / `units.save` exist** (catalog.edit) | no unit categories: stub that column |
| Plans d'activité | V-29 | activity types only (0045: `activity_types.list` / `.save`) | no activity plans: stub |

No new op was added for V8: units already have list / save; every other page lacks its data.

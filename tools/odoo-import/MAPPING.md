# Odoo import — files, columns, mapping

Reads Odoo **export files** (CSV or XLSX). Never talks to Odoo, no API key, no network. The only
connection it ever opens is `--load`'s `--database-url`.

## Run

```bash
cd tools/odoo-import
npm ci
# 1. Dry run (default): validates, prints the report, writes NOTHING.
npm run import -- --customers clients.xlsx --suppliers fournisseurs.xlsx --products articles.xlsx \
  --customer-invoices factures_clients.xlsx --supplier-bills factures_fournisseurs.xlsx
# 2. Load into a TEST database first, as an owner of the company:
npm run import -- <same files> --load --database-url "$DATABASE_URL" --company <company uuid> --as-owner <owner user uuid>
```

- Any file can be left out; give the partner files together with the invoice files so the dry run
  can check every invoice's partner.
- `--load` is **refused** while the dry run has rejected rows. Fix them in Odoo and export again, or
  add `--allow-rejected` to load the rest (rejected rows are listed and left out).
- One transaction per file, in this order: customers, suppliers, products, customer invoices,
  supplier bills. A file is loaded whole or not at all; the first failure stops the run (earlier
  files stay loaded and complete; a re-run skips them).
- **Re-running is safe**: every record's Odoo reference is stored (`import_refs`); a second run
  loads 0 new rows. An open invoice whose amount changed in Odoo since is reported, not changed:
  record that payment in the ERP.
- The `--database-url` login must be allowed to `SET ROLE app_user`; `--as-owner` must be an active
  owner of `--company` (else `not_owner`, nothing written). The URL is never printed.
- Open invoices and bills (1580) go through `app.add_customer_open_item_once` /
  `app.add_supplier_open_item_once` and their PIN gate: the `--database-url` login must be a
  **superuser or have BYPASSRLS** (the tool sets `app.pin_operator`); any other login stops at the
  customer invoices file with `pin_required` (customers, suppliers and products are already loaded).

## Exports Ali must produce in Odoo

In each list: tick the box at the top of the list to select all rows (then "Sélectionner tout" if
Odoo offers it), **Action ⚙ › Exporter**, format **XLSX**, and tick **"Je veux mettre à jour des
données (export compatible avec l'import)"** — this adds the `id` column (Odoo's external ID) that
makes re-runs and partner matching exact. Without it the import still works (French labels are
read), but matching falls back to ICE / internal reference / name.

| File | Odoo app › menu | Filter | Columns to add |
|---|---|---|---|
| `--customers` | Ventes › Commandes › Clients (or Comptabilité › Clients › Clients) | none (all) | Nom, Est une société, N° TVA, ICE (if the field exists), Rue, Rue 2, Code postal, Ville, Pays, Téléphone, Mobile, Courriel |
| `--suppliers` | Achats › Commandes › Fournisseurs (or Comptabilité › Fournisseurs › Fournisseurs) | none | same as customers |
| `--products` | Inventaire › Produits › Produits (or Ventes › Produits › Produits) | none (archived ones are not exported by default) | Référence interne, Nom, Unité de mesure, Prix de vente, Coût, Catégorie de produit, Type de produit |
| `--customer-invoices` | Comptabilité › Clients › Factures | **Non payées** (unpaid / partly paid), posted | Numéro, Date de facturation, Date d'échéance, Partenaire, Total, Montant dû, Statut, Type, Devise |
| `--supplier-bills` | Comptabilité › Fournisseurs › Factures | **Non payées**, posted | Numéro, Date de facturation, Date d'échéance, Partenaire, Référence de la facture, Total, Montant dû, Statut, Type, Devise |

Menu names are those seen in Ali's Odoo (recon 2026-11-17); field labels differ a little between
Odoo versions — the importer accepts the variants below, and the dry run names any required column
it could not find.

## How headers are matched

Folded first: accents dropped, lower case, punctuation as spaces (`Date d'échéance` =
`DATE D ECHEANCE` = `date d echeance`). First alias found wins. Unknown columns are ignored and
listed as unused.

## Customers / suppliers → `app.create_customer` / `app.create_supplier`

| Our field | Odoo label(s) | Technical name | Rule |
|---|---|---|---|
| ref (import_refs) | ID / ID externe | `id` | `odoo:<id>`; without it `ice:<ICE>`, else `name:<folded name>` |
| name (**required**) | Nom, Nom affiché | `name`, `display_name` | blank → rejected `no_name` |
| ice | ICE, N° ICE | `l10n_ma_ice`, `x_ice`, `x_studio_ice` | 15 digits after removing spaces, dots, dashes |
| ice (fallback) / tax_id | N° TVA, Numéro de TVA, NIF, Identifiant fiscal, TVA | `vat` | 15 digits → ICE; 6–10 digits → IF (`tax_id`); else warning `ice_format` [Verify], kept in import data |
| ice (fallback) | Registre de commerce, ID entreprise | `company_registry` | 15 digits → ICE, else kept in import data |
| is_company | Est une société / Type de société (Société / Particulier) | `is_company` / `company_type` | Vrai/Faux, True/False, oui/non; default company |
| legal_name | = Nom when a company | | |
| address | Rue, Rue 2, Code postal | `street`, `street2`, `zip` | joined with ", " |
| city | Ville | `city` | |
| phone | Téléphone (else Mobile) | `phone`, `mobile` | |
| — (import data) | Courriel / E-mail, Pays, Mobile | `email`, `country_id` | no column of ours yet; kept in `import_refs.data` |
| photo_path | — | — | placeholder `placeholder:odoo-import` (required by our table) |

Rejected: no name, same Odoo ID twice (`duplicate`). Merged into the first row, warning [Verify] (Ali
2026-11-17): same ICE as an earlier row (`merged_same_ice`, same legal company under another name), or
same name as an earlier row with no ICE of its own (`merged_same_name`, a copy). Each merged row's Odoo
ref and name get their own `import_refs` row pointing at the kept partner, so invoices written to the
merged name find it. Warning: same name twice with two different ICEs (`same_name`: two companies), ICE not 15 digits (`ice_format`), ICE from a number cell with its leading
zeros restored (`ice_padded`). At load: same ICE, else exactly one partner of ours with the same
name → **linked** (nothing changed, not duplicated); several with that name → refused
`ambiguous_in_db`. Each new partner opens its Checker text check (as any new partner).

## Products → `units` + `items` (RLS: `catalog.edit`)

| Our field | Odoo label(s) | Technical name | Rule |
|---|---|---|---|
| ref | ID | `id` | `odoo:<id>`, else `code:<code>` |
| code | Référence interne, Référence | `default_code` | blank → `ODOO-<id number>` (warning `code_generated`); no code and no ID → rejected `no_code` |
| name (**required**) | Nom | `name` | |
| base unit | Unité de mesure, UdM | `uom_id` | unit found by code (accent / case-insensitive) or created; blank → `Unités` (warning) |
| — (import data) | Prix de vente, Coût, Catégorie de produit | `list_price`, `standard_price`, `categ_id` | no column of ours yet (cost comes from stock movements); kept in `import_refs.data` (owner only) |
| — | Type de produit | `type`, `detailed_type` | Service / Combo → skipped `service` |
| — | Actif | `active` | Faux → skipped `archived` |

Rejected: duplicate code or ID. At load: an item of ours with the same code → linked. No stock
quantity is imported (stock is counted in our app).

## Open customer invoices / supplier bills → `app.add_customer_open_item` / `app.add_supplier_open_item` (0042)

Each unpaid Odoo document becomes an **opening open item**: amount = what is still due, its own
date and due date, reference = the **Odoo number**. Never `app.post_invoice`: our invoice numbers
stay ours; openings are outside our numbering, invoice mentions and TVA summaries.

| Our field | Odoo label(s) | Technical name | Rule |
|---|---|---|---|
| opening_ref + import ref (**required**) | Numéro | `name` | blank or `/` → rejected; same number twice → rejected `duplicate` |
| date (**required**) | Date de facturation | `invoice_date` | YYYY-MM-DD, DD/MM/YYYY or date cell; after today → rejected `future_date` |
| due date | Date d'échéance | `invoice_date_due` | before the date → warning `due_before_date` [Verify], due date set to the invoice date |
| partner (**required**) | Partenaire / Client / Fournisseur | `partner_id` (+ `partner_id/id`) | by Odoo ID first, else name, else the company part of "Société, Contact"; not found → rejected `partner_not_found`, several → `partner_ambiguous` |
| amount (**required**) | Montant dû | `amount_residual` (or `amount_residual_signed`) | centimes; 0 → skipped `paid`; signed amounts: bills are negative in Odoo and are turned positive |
| — (check / import data) | Total | `amount_total` (or `amount_total_signed`) | due more than total → rejected |
| supplier_ref (bills) | Référence de la facture | `ref` | the supplier's own number |
| — | Statut | `state` | not posted (Brouillon, Annulé) → skipped `not_posted` |
| — | Type | `move_type` | Avoir / `out_refund` / `in_refund` (or a negative amount due) → rejected `credit_note`: enter it by hand |
| — | Devise | `currency_id` | not MAD → rejected |

Amounts: `1 234,56`, `1234.56`, `1.234,56`, `12 000,00 DH` and number cells are read exactly
(integer centimes); `1,234` / `1.234` are ambiguous and refused.

**Totals:** the report gives the amount due to load per file. At load, inside the transaction, the
sum stored for the numbers loaded must equal the file's sum, else the file is rolled back
(`totals_mismatch`). The same totals then show in `app.receivables_aging` / `app.payables_aging`.

A customer with an old lump opening balance (`set_customer_opening_balance`) cannot also get open
items (`already_decided`), and the other way round.

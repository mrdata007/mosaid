# Inventaire + Fabrication — what the database backs and what it lacks (2026-11-18)

Screen ids from `replica/odoo-catalogue/inventaire.md` (I-00 … I-15 catalogued so far; the rest of the menu
tree, I-00, is listed by menu name). Ops = served today (read only, existing tables / functions, no new
rule). Our stock is a ledger (`stock_movements`) + levels + CMUP; documents are receipts (0025), delivery
notes (0028) and transfers by `app.transfer_stock`. There are **no pickings / operation types / reservations
/ routes / reordering rules / manufacturing orders with BoM**. Fabrication = production runs of products
with steps (0007, 0021).

| Screen (Odoo menu) | Catalogue | Ops / data | State |
|---|---|---|---|
| Vue d'ensemble (operation-type cards) | I-01 | counts from `receipts.list`, `deliveries.list`, `transfers.list`, `runs.list` totals | partial: no operation types, no "Prêt / En attente / En retard" (no reservation, no scheduled date on our documents) |
| Réceptions list / form | I-10, I-11 | `receipts.list` / `receipts.get` (purchases.view) | live (read); Odoo "Prêt" = our draft; no kanban stages beyond status |
| Livraisons list / form | I-15, I-11 | `deliveries.list` / `deliveries.get` (sales.view) | live (read) |
| Interne (internal transfers) | I-00 | `transfers.list` (stock.view_movements) | live: `transfers.list`, `stock.transfer` (step-up, 0054); a transfer is two ledger rows, no draft / validate document, no chatter record type |
| Opérations détaillées / Mouvement de stock dialog | I-12 | `stock.moves` (filter by item / location / batch) | live (read) |
| Prévision de Stock (forecast) | I-13 | none: no reservations, no expected dates on open orders tied to stock | stub |
| Fabrications (from Inventaire) | I-00 | `runs.list` / `runs.get` | live (read) |
| Ajustements de stock (physical count screen, "Appliquer") | I-00 | history: `stock.moves` filter `corrections`; writing: `stock.post` type adjustment (one line), `stock.revalue` / `stock.reverse` (stock.correct, step-up, 0054) | partial: no count session (counted vs theoretical qty, apply all) table |
| Rebut | I-00 | `stock.scrap` (into the damaged location, step-up, 0054); `transfers.list` filter `to_damaged` | partial: no scrap reason / scrap document |
| Réassort (replenishment) | I-00 | `stock.reorder` (app.low_stock_items: min only) | partial: no max qty, no preferred supplier, no "Commander" action |
| Produits / Variantes | I-00 | `items.list`, `stock.items` | partial: no variants, categories, product types, barcodes |
| Analyse › Stock | I-00 | `stock.items` (qty, usable, value with stock_value.view), `stock.on_hand` | live (read); total stock value: not in ListTotals (no value measure in the shared shape) |
| Analyse › Emplacements | I-00 | `stock.on_hand` groupBy location | live (read) |
| Analyse › Historique des déplacements | I-00 | `stock.moves` | live (read); no date range in ListQuery (filters only) |
| Vieillissement de l'inventaire | I-00 | none (CMUP, no valuation layers per receipt) | stub |
| Performance | I-00 | none | stub |
| Lots / numéros de série | — | `batches.list` (FEFO order, expired filter), `batches.suggest` (app.suggest_batches, skips expired) | live (read); no serial numbers |
| Configuration: Entrepôts, Emplacements | I-00 | `locations.list` (kind warehouse / vehicle / damaged, flat) | partial: no warehouse → location tree |
| Configuration: Types d'opérations, Stratégies de rangement, Catégories, Attributs, Conditionnements, Règles de réassort, Catégories UdM, Modes d'expédition | I-00 | none (units only: `units.list`) | stub |

## Fabrication

| Screen | Ops / data | State |
|---|---|---|
| Ordres de fabrication list / form | `runs.list` / `runs.get` (steps, usage lines, minutes for every member, labour with costs.view) | live (read); writes: `runs.create`, `runs.close`, `runs.set_abnormal`, usages ops (existing) |
| Nomenclatures (BoM) | none: a product has steps, not a component list; materials are counted per run | stub (estimate functions use past runs instead) |
| Postes de travail | none: steps are per product, no work-centre table | stub |
| Produits | `products.list` / `products.get` (steps, stock item, run counts) | live (read) |
| Minutes per worker without costs.view | `runs.get` minutes from app.run_step_times (0050, every member; Fable 2026-11-18 "time is not money"); labour stays costs.view; output value needs costs.view AND stock_value.view | live (read) |
| Planification, OEE, Rebuts de production | none | stub |

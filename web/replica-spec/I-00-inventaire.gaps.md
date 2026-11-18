# I-00 … I-57 Inventaire (W7a) — what is stub, absent or missing

Built 2026-11-18 on `feature/web-inventaire` (web/ only, not merged). Stub = drawn inert in the replica build only
(`VITE_REPLICA=1`); absent = not in the pilot build. Odoo 17 references (`replica/screens/inventaire/`, git-ignored);
I-70 … I-104 (Odoo 20 trial) read for behaviour only.

## Tile and menus (I-00)

The tile needs `stock.view_movements` (every stock template holds it: magasin, production, chef de chantier). Live:
Vue d'ensemble; Opérations › Réceptions (purchases.view), Livraisons (sales.view), Interne, Rebut, Réassort;
Produits › Produits, Variantes; Analyse › Stock, Emplacements, Historique des déplacements; Configuration ›
Entrepôts, Emplacements, Catégories d'unités de mesure. Replica-only ("not built" page or stub list): Fabrications
(other app), Ajustements de stock, Vieillissement de l'inventaire, Performance, Paramètres, Types d'opérations,
Stratégies de rangement, Catégories de produits, Attributs, Conditionnements de produits, Règles de réassort, Modes
d'expédition.

## Missing ops (exact contracts proposed; none moves stock without the PIN)

| Screen | Missing | Contract |
|---|---|---|
| I-20 Ajustements de stock | a count in a depot (only `site_stock.count` exists, for a site store) | `stock.count` (stock.post · stepUp **y** · `_once` **y** · write): `{ clientEventId, itemId, locationId, batchId: Id \| null, countedQtyBase: number >= 0 }` -> `{ movementId: Id \| null }` = one `adjustment` of (counted - ledger) in the database, same -> null (as `site_stock.count`). Today the web could only send `stock.post` type adjustment with a difference it computed itself and no clientEventId: not used. |
| I-10 / I-15 lists | De / Vers / Document d'origine columns | `receipts.list` row + `locationId`, `locationName`, `purchaseOrderNumber` (string, nullable); `deliveries.list` row + `locationId`, `locationName`, `salesOrderNumber` (read, no migration). |
| I-10 | printed receipt number (Odoo WH/IN/00041; ours `2026/0041`) | `receipts.list` / `.get` + `displayNumber` (the 0056 rule, e.g. `RE-2026-0041`; needs the number format in the database). |
| I-15 Nouveau | a free delivery note | `deliveries.create` + `clientEventId` (pattern 0052: same id + same content -> same id; other -> invalid_event). Until then Nouveau is a stub (a double click would make two drafts). |
| I-16 / I-21 forms | a past transfer / scrap by id | `transfers.get` (stock.view_movements · read): `{ transferId }` -> the `transfers.list` row or null. Today the form reads the first page (newest 80) and rows open nothing. |
| I-16 / I-21 | a batch for a batch-tracked item | the screen sends `batchId: null`; the server answers `batch_required` / `invalid_movement` in plain words. Next: pick from `batches.suggest` (exists; web step, no op). |
| I-01 cards | per-warehouse operation types, "En retard", "Reliquats", Retours / Manufacturing / PdV | no operation-type table, no scheduled date on receipts / delivery notes, no backorders. Cards are per document kind; subtitle = the default depot. |
| I-40 | Virtuellement disponible / Entrant / Sortant, row buttons, footer totals | forecast = open PO lines + draft receipts - draft delivery notes per item: `stock.items` + `incomingQtyBase`, `outgoingQtyBase`, `forecastQtyBase` (read; SQL in the registry); totals of the page: `ListTotals` on `stock.items`. |
| I-41 | Quantité réservée, pivot / graph | no reservation in the database; pivot / graph need `stock.on_hand` aggregate (`stock.on_hand_aggregate`: rows item / location, measure qty; read). |
| I-42 | De / Vers on one row (Odoo move lines) | our ledger has one location per row (a transfer = two rows); Référence = `sourceType` + number: `stock.moves` + `documentNumber` (read). |
| I-31 | Disponible "514,00 Unités" text, Prévisions | the shared SmartButton shows an integer `count` only (decimal quantity shown as a plain number); forecast as I-40. |
| I-50 … I-57 | settings, warehouse address / routes / short name, operation types, putaway, packaging, reorder rules, carriers | no tables (stubs). Entrepôts = locations of kind warehouse; address / stock location columns stub. |

Shared view gaps (engines frozen, noted only): no left search panel (I-22, I-40: Entrepôts / Catégorie); list row
buttons (Historique / Réassort / Copier / Appliquer) do not exist in the list engine; an empty i18n string is read as
missing by i18next (`returnEmptyString: false`): blank headers (☆, pencil) use a no-break space.

## Gates (2026-11-18, full `e2e:replica` run on port 4195 after the rebase on feature/plan-4b-web: 112 passed)

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| I-01-vue-ensemble | pass | 26.7 % | 52.5 % | (c) control panel without search box / pager / gear (no search on our cards), systray (b); whole: 3 cards vs 11 (no per-warehouse operation types, no Retours / Manufacturing / PdV), colour bars, "En retard" / "Reliquats" links (c); counts are data (a) |
| I-10-receptions-list | pass | 12.2 % | 16.0 % | (c) the facet "Réceptions" in the search box (our list is receipts only), pager 1-5 / 5 vs 1-80 / 4634 (a), systray (b); rows: De / Vers / Document d'origine stub columns are empty (c), the Achats replica receipts vs 80 (a) |
| I-11-picking-done-top | pass | 13.7 % | 38.4 % | (c) steps Brouillon › Fait (no Prêt state), Annuler instead of Retourner, smart button Bon de commande added, bookmark / systray (b); whole: field rows (Référence fournisseur instead of Date planifiée), Demande / Conditionnement line columns, chatter in the frame |
| I-40-analyse-stock | pass | 8.7 % | 21.2 % | (c) no left search panel (Entrepôts / Catégorie): every column starts 231 px further left; row buttons and pencil absent; systray (b) |

# V-13 Analyse des ventes (graph / pivot / list), V-14 par vendeurs, V-15 produits, V-16 par clients — gaps

Backed by `orders.aggregate` (sales.view; sums made by the database; no status filter = cancelled left out, 0058):
dimensions `customer | status | month | year`, measures count / HT / TVA / TTC / `toInvoiceHtCentimes`, filters
`mine | open | closed | cancelled | to_invoice`, the orders' text search, a period `dateFrom` / `dateTo` (order
date, both ends kept). "Bons de commandes" = `open` + `closed` (the same rows as no status filter);
"Date de la commande" options (365 derniers jours, the last three months, the four quarters, three years; one at a
time) = the period. Plan Block 2 V7 check: `src/apps/ventes/__tests__/analyse.test.tsx` and
`e2e/ventes-analyse.spec.ts` compare every number shown with the sums of the invented orders worked out again in
the test (the server's rule written out, not the fixture's answer); `e2e/real-api` compares the pivot with SQL
run on the real database.

Gate 2 (`npm run e2e:replica`, 2026-11-18). Letters = accepted reasons of plan W-D4b §3.

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-13-analyse-ventes-graph | pass | 6.6 % | 6.6 % | — (line of 365 days of company orders vs one invented month, masked (a); systray (b)) |
| V-13-analyse-ventes-pivot | pass | 7.4 % | 10.5 % | whole: the reference opens the columns by sales team ("Ventes", (c)) and 12 months of company data (a) |
| V-14-analyse-vendeurs-graph | pass | 9.8 % | 9.8 % | stub screen: group-by facet "Vendeur" not drawn (c: no salesperson dimension), so the search box stays narrower; tooltip of the pivot button under the cursor (a); bar of company data (masked, a) |
| V-15-analyse-produits-pie | pass | 7.2 % | 7.3 % | stub screen: no pie (c: no per-line aggregate) |
| V-16-analyse-clients-graph | pass | 7.2 % | 7.2 % | — (60 company customers vs 5 invented, masked (a)) |

## Missing ops (the web stops there; contracts as the audit `2026-11-18-web-next-ops-audit.md` V7-4 … V7-6)

| Element | Contract needed |
|---|---|
| ~~V-14 whole screen; group-by "Vendeur" on V-13 / V-16~~ (done in GW3: 0166) | `orders.aggregate` dimension `salesperson` (split the enum: `OrderAggDimension = AggDimension + 'salesperson'`; sales.view · read · stepUp n). Row label = member display name (the source of `members.pick`). `quotes.*` keep `AggDimension`. |
| V-15 whole screen; group-by Produit; measures Qté commandée / livrée / facturée / à facturer / à livrer, Montant hors taxes facturé, # de lignes | `orders.lines_aggregate` (sales.view · read · n): `rows` enum `item \| customer \| salesperson \| month \| year \| status`, `cols` same or null, `filters` + `search` + `dateFrom` / `dateTo` as `orders.aggregate`; cells `count` (lines), `orderedQty`, `deliveredQty` (item lines), `invoicedQty`, `toInvoiceQty`, `htCentimes`, `toInvoiceHtCentimes`, `invoicedHtCentimes` + `truncated` + totals; all sums in SQL, the line-progress rule of `orders.get`. |
| V-13 List view (Date de la commande · Commande associée · Produit · Vendeur · Équipe commerciale · Total) | `order_lines.list` (sales.view · read · n): `listQuery` filters `mine \| open \| closed \| cancelled \| to_invoice`, search `customer \| number \| item`, sort `date \| number \| customer \| total`, rows `orderId, displayNumber, orderDate, itemId, itemName, salesperson, htCentimes, vatCentimes, ttcCentimes`; one statement, paged 80. |
| Filtre "Devis" (quotes inside the sales analysis) | either `quotes.aggregate` merged in the view (two calls, the web never adds them up: needs a server total) or a `sales.aggregate` over quotes + orders. Not decided: stub. |
| Filtre "Entièrement facturé" | `ORDER_FILTERS` + `fully_invoiced` (the invoice status rule of `orders.list`). |

## Stubs and differences (replica build draws stubs inert; the pilot build hides them)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| View buttons | Graphique · Tableau croisé dynamique · **Liste** (V-13) | Liste = stub button (no `order_lines.list`) | (c) |
| Graph x axis | Date de la commande by **week** ("17 nov. 2025 …") | by **month** (the op's finest date step) | (c) no week / day dimension; ask for `week` on `orders.aggregate` if wanted |
| Graph toolbar (line) | Barres · Courbe · Camembert, Empilé, **Cumulatif**, Descendant, Ascendant | no "Cumulatif" | (c) the cumulative line would add sums in the browser (W-D4: never) — needs a server running total |
| Pivot columns | Total ▸ **Ventes** (sales team) | Total (closed) | (c) no sales team in the database (V4 verdict) |
| Mesures | 15 measures | live: Montant hors taxes à facturer, Total, Total hors taxes, Nombre; the others stubs (# de lignes, Montant de la remise, Montant hors taxes facturé, Poids brut, Qté …, Remise %, Volume) | (c) `orders.lines_aggregate` (quantities, HT facturé, lines); no discount / weight / volume on our lines |
| "Nombre" | report lines | **orders** (`count` of `orders.aggregate`) | (c) until `orders.lines_aggregate` |
| Regrouper par | Vendeur · Équipe · Client · Pays · Secteur · Produit · Variante · Catégorie · Statut · Date ▸ (Année … Jour) | live: Client, Statut, Date de la commande (= month); others stubs | (c) no salesperson dimension yet, no team / country / sector / category / variant in the database |
| Facet "Vendeur" (V-14), "Client" (V-16) | group-by facet at opening | V-16: live (`?g=customer` on entry, once); V-14: none (stub screen) | (c) |
| "Insérer dans feuille de calcul", "Ajouter un groupe personnalisé", "Ajouter un filtre personnalisé", pivot "Télécharger le xlsx" | shown | stubs | (b) spreadsheet app / custom SQL not ours; xlsx export later |
| Pie colours (V-15) | categorical palette | — (stub screen, no pie drawn) | (c) |

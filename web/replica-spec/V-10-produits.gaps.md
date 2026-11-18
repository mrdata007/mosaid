# V-10 Produits (kanban / list), V-11 product form (+ Plus menu), V-12 Variantes de produit — gaps

Backed by `stock.items` (list / kanban, every member), `items.list` + `stock.items` by code (form), `items.save`
(catalog.edit: name, internal reference, unit, minimum, batch tracking, archive), `units.list`, chatter record type
`item`. Our product = a stock item (the database has no product template / variant split: one item = one variant).
**Prices follow permissions:** "Coût" (list column, optional menu, form field) is drawn only with `costs.view`; its
value = the item's CMUP stock value (sent by the server only with `stock_value.view`, else null = empty) / the
quantity in stock, rounded, display only. The database has **no sale price**: "Prix de vente" is a stub everywhere.

Gate 2 (`npm run e2e:replica`, 2026-11-18). Letters = accepted reasons of plan W-D4b §3.

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-10-produits-kanban | pass | 12.4 % | 6.1 % | default facet "Peut être vendu" not drawn (c), systray (b), our view-button icons (d), Nouveau indigo (f), cursor / drop marker (a) |
| V-10-produits-list | pass | 7.5 % | 7.4 % | — (facet (c), systray (b), header words cut differently (a)) |
| V-11-produit-form | pass | 9.8 % | 16.8 % (V5-fix: was 15.4, the live policy + its help) | smart buttons without counts + own icons (c, d), language badge "FR" not drawn (b), systray / bookmark (b), pager 1 / 1 (opened by URL); whole: field help texts, "?" tooltips, stub values (c), invented name (a) |
| V-11-produit-form-plus-menu | pass | 12.2 % | 15.2 % | as V-11-produit-form; menu items without counts (c), own icons (d), the open "Plus" teal border not drawn |
| V-12-variantes-list | pass | 8.3 % | 8.1 % | facet "Peut être vendu" (c), systray (b), our view icons (d) |

All numbers placed from the JPEGs (card, sheet label / star / photo / check row, list column x) are marked
`provisional` in `odoo-metrics.css` or the spec's `source`: the cataloguer measures V-10 / V-11 / V-12 later.

## Kanban / list (V-10, V-12)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Default facet "Peut être vendu"; filters Interventions, Produits, Disponible dans le PdV, Peut être vendu / acheté / note de frais, Favoris, Avertissements | shown | not drawn; **Archivé** live (archived items hidden without a facet, as the reference) | (c) no such flags / favourites / warnings on items |
| Regrouper par Type de produit · Catégorie · Catégorie PdV | shown | **Unité de mesure** | (c) items have no type or category; the unit is one of the reference's "select" fields |
| Search | name, reference, … | Produit (name contains), Référence interne (code contains) | stock.items searchFields |
| Kanban card line "Prix : 0,00 DH" | shown | "En stock : 12,00 Unité" | (c) no sale price in the database; the quantity is live data in the same place |
| Card star / list ☆ column | shown | stub (replica build), absent in the pilot build | (c) no favourites |
| Card image | placeholder picture | the item's photo (`file:` path -> `/v1/files/<id>`), else our drawn placeholder; an unreadable file falls back to it | (d) own drawing; product photos are allowed (no people) |
| List columns Étiquettes de modèle de produit, Prix de vente, Prévu; V-12 Valeurs de la variante | shown | stubs (replica), absent (pilot) | (c) no tags, sale price, forecast, variants |
| Coût | shown | live with `costs.view` (value needs `stock_value.view`), else no column and not in the optional menu | plan V6 rule |
| En stock, Unité, Référence interne, Nom | shown | live (qtyBase, unitCode, code, name) | — |
| Pager "1-80 / 10000+" | capped count | exact count | (a) |
| Nouveau | live | stub (replica), absent (pilot) | `items.save` needs a photo on create and the web has no upload yet (STATUS: missing) |
| Activité view button | shown | stub | (c) no activity op on items |

## Form (V-11, V-11-plus-menu)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Smart buttons Documents · Entrée / Sortie · Nomenclature · Stratégies de rangement · Plus (Points qualité, Vendu) | counts | stubs without counts (replica), absent (pilot) | (c) no op gives these counts per item (moves by item id, documents, BoM, putaway, quality, sold qty) |
| Réapprovisionner · Imprimer les étiquettes | live | stubs | (c) no replenishment / label printing op |
| Star, language badge "FR" | shown | star stub; badge not drawn | (c) favourites; (b) translations UI |
| Peut être vendu / acheté / note de frais | checkboxes | stubs (unchecked, inert) | (c) no such flags |
| Picture box (camera +) | upload | the photo or the empty box, inert | no web upload yet |
| Politique de facturation | selection + italic help "Vous pouvez les facturer avant qu'ils ne soient livrés." | **live** (0077 `invoicePolicy`, items.save with catalog.edit): Quantités commandées / Quantités livrées, our help for each value (the 'livrées' sentence is ours, not captured) | — |
| Informations générales: Product Type (+ its help text), UdM achat, Prix de vente, Taxes à la vente, Catégorie de produit, Code-barres, Étiquettes, Notes internes | shown | stubs (Notes internes and help texts not drawn) | (c) not in the database |
| Unité de mesure, Référence interne | shown | live (items.save baseUnitId / code) | — |
| Coût "par Unités" | shown | live read-only with `costs.view` | plan V6 rule |
| Tabs Attributs & Variantes, Vente, Comptabilité | shown | stub tabs (inert) | (c) no variants, sale descriptions / PdV, accounts |
| Tab Inventaire | routes, logistics, packaging | **ours:** En stock, Stock minimum, Suivi par lots (live) | (c) the database's inventory fields instead of Odoo's |
| Gear | Archiver, Dupliquer, Supprimer, … | Archiver / Désarchiver live; Dupliquer / Supprimer stubs | (c) |
| Inactive tab borders | each tab outlined | only the active tab | to check by the cataloguer (generic notebook, V-03 shows none) |
| Opening a product | by id | items.list (whole list, cached) + stock.items by code | no `items.get` (STATUS: missing) |
| Chatter | shown | live (record type `item`) | — |

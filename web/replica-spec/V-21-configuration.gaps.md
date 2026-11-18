# V-21 … V-28 Ventes › Configuration lists (plan 4b Block 2 V8) — gaps

What the database lacks is listed in `db/gaps/V8-ventes-configuration.md` (unchanged by V8). This file lists what
the web draws for each screen and why it differs from the reference.

| Screen | Ours | Pilot build | Replica build |
|---|---|---|---|
| V-21 Équipes commerciales (config list) | stub list | absent (menu, and "Cet écran arrive bientôt." by URL) | header ⠿ · Équipe commerciale · Alias · Chef d'équipe, 4 blank rows, no request |
| V-22 Modes d'expédition | stub list | absent | header ⠿ · Mode de livraison · Fournisseur, 4 blank rows |
| V-23 Étiquettes | stub list | absent | header Nom de l'étiquette · Couleur, 4 blank rows |
| V-24 Attributs | stub list | absent | header ⠿ · Attribut · Type d'affichage · Mode de création des variantes, 4 blank rows (empty in the reference too) |
| V-25 Catégories de produits | stub list | absent | header Catégorie de produit, 4 blank rows |
| V-26 / V-27 Paiements en ligne | drop (W10c-7) | absent | menu entries inert, no screen |
| V-28 Catégories d'unités de mesure | **live**: `units.list` (every member) + `units.save` (catalog.edit); title "Unités de mesure", one row per unit, sort / search / paging in the page (the op answers the whole small set) | list + form (create, rename); Nouveau only with catalog.edit, read-only form without | + stub column "Catégorie" |
| V-29 Plans d'activité | not built (not in plan V8's list; menu entry not drawn) | absent | absent |

Gate 2 (`npm run e2e:replica`, 2026-11-18). Letters = accepted reasons of plan W-D4b §3.

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-21-config-equipes-list | pass | 8.8 % | 9.7 % | (c) no data: no pager "1-1 / 1", no row ("Ventes", alias, leader avatar, masked); (b) systray |
| V-22-modes-expedition-list | pass | 9.1 % | 9.3 % | (c) no data: no pager, no row "Livraison standard / Prix fixe" (masked); (b) systray |
| V-23-etiquettes-list | pass | 9.1 % | 9.3 % | (c) no data: no pager, no row with its colour square (masked); (b) systray |
| V-24-attributs-empty | pass | 6.6 % | 6.8 % | — |
| V-25-categories-produits-list | pass | 9.8 % | 15.3 % | (c) 54 company rows and the scrollbar they bring (row 1265 wide, sliders at 1238; ours 1280 / 1253, not compared); no pager |
| V-28-categories-udm-list | pass | 9.9 % | 12 % | (c) title "Unités de mesure" and column "Unité de mesure" (ours lists units, not categories); 7 categories with unit pills vs 2 invented units (masked); "Catégorie" stub column empty; (b) systray |

Other differences (all screens):

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Column x / widths | measured | read off the JPEGs (header text x - 4.8 px padding), `provisional` | no metrics file for V-2x; cataloguer to measure |
| Blank rows | 4 rows to y ≈ 296 | `--o-list-blank-row-h: 38px`, `provisional` | read from the JPEG |
| ⠿ handle (V-21, V-22, V-24) | drag to reorder | inert stub column (34 wide), no glyph | (c) no sequence column in the database |
| Search panel of the stub lists | Archivé / Chef d'équipe, Fournisseur | drawn inert (stub filter / group-by) | (c) |
| Sliders icon of the header | always | replica build: always (opens "Ajouter un champ personnalisé", inert); pilot: only with optional columns | drop (Studio) |
| View switcher | none (one view) | none (`ViewSwitcher` hides a single view in both builds) | — |
| Duplicate unit code | Odoo's own message | the generic error box: the API answers 500 `internal` for the unique (company, code) | missing error code, see below |

## Missing ops / codes (the web stops there)

| Element | Contract needed |
|---|---|
| V-21 … V-25 rows | none until a data plan (Fable) adds the tables: `sales_teams`, `shipping_methods`, `sales_tags` (+ link to quotes / orders), `product_attributes` (+ values), `product_categories`. Each would be `<name>.list` (sales.view · read · listQuery) + `<name>.save` (sales.manage · stepUp n · `_once` n). |
| V-28 Catégorie column | `unit_categories` table + `units.list` row gains `categoryId`, `categoryName`, `ratio` (decimal string), `isReference` (Odoo's pills); a data plan first. |
| Duplicate unit code | `units.save` mapping the unique violation (23505 on `units (company_id, code)`) to a 409 `duplicate_unit` (new DB code `duplicate_unit`, like `duplicate_partner`); the web then says "Cette unité existe déjà." |
| Unit archive / delete | none in the database (`units` has no `active`; delete would break items' `base_unit_id`). Not drawn. |

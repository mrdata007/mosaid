# M-AC-00 Accueil (owner home) — Mosaid only

Plan 4b Block 4 L3 ("owner home" and "on vous doit"), kept simple by Ali decision 19: the same Odoo look (white
cards, hairline border, the app grid's radius), big tiles with an icon and a short word, few choices. No Odoo
reference: gates 1 and 2 do not apply. Gate 3 only: `e2e/accueil.spec.ts` (`e2e/__screenshots__/accueil.spec.ts/`).

| Id | Screen | Route | Ops | Baseline |
|---|---|---|---|---|
| M-AC-01 | Tiles by right: On vous doit (overdue in red), Vous devez, Trésorerie, À vérifier, Marchés : prochaines dates (J-n chips), Achats en attente, Stock bas, Chantiers en cours | `/a/accueil/accueil` | `accounting.dashboard`, `checks.waiting`, `purchase_orders.kpis`, `tenders.list`, `stock.reorder`, `projects.list` | `accueil-owner`, `accueil-ventes` |
| M-AC-02 | "Ouvrir cette page à la connexion" (browser screen preference `home.start`, lib/prefs.ts): `/` sends to Accueil until it was seen once in this page load | `/` | — | (e2e test) |

Rules: an op is asked only when the person holds its right (`logic.wanted`); a section the server sends as
null, or a figure not asked, has no tile (never a 0). Every figure is the server's (the one sum on screen:
Achats en attente = `waiting + late`, both server counts, the same set as the list filter "À recevoir").

## Gaps (no new server op made; nothing drawn as a stub)

- **Marchés publics has no web screen yet**: the tender tile is drawn without a link (`TARGETS.tenders` points at
  `marches/marches`; it becomes a link by itself when an app `marches` with an action `marches` lands).
  The dates come from `tenders.list` (stages repère / étude / préparation, deadline order, 20 rows), the next
  three still to come; `daysLeft` and the chip colour are the server's.
- **Chantiers en cours** = `projects.list` filter `accepted` (its `total`). `chantiers.list` (sites.view) has no
  "in progress" filter (only active / archived, which keeps closed jobs); the tile opens Projet › Projets
  filtered "Accepté". Every member sees it (projects.list is every member's).
- **Achats en attente** opens Achats › Bons de commande filtered "À recevoir" (the list has no `waiting` / `late`
  filter in the web yet, gaps A-01).
- **Trésorerie** opens Comptabilité › Tableau de bord (no cash-register list screen).
- **Stock bas** = the length of `stock.reorder` (app.low_stock_items()); shown to people who may open Inventaire
  (`stock.view_movements`, the app's right; the op itself is every member's), opens Inventaire › Réassort.
- **No drawn app icon** for Accueil yet (design/icons/apps): the tile uses the generic glyph.
- **Start page across devices**: kept in this browser only (lib/prefs.ts) until a user-settings op exists.

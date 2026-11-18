# F-00 … F-52 Fabrication (W7b) — what is stub, absent or missing

Built 2026-11-18 on `feature/web-fabrication` (web/ only, not merged). Stub = drawn inert in the replica build only
(`VITE_REPLICA=1`); absent = not in the pilot build. Ali's Odoo app is empty (7 cancelled MOs, no BoM, no work centre):
the references are the empty states, the cancelled MO form and the new forms (`replica/screens/fabrication/`,
git-ignored). Workers' shop-floor screens (phone, faces, taps) are Block 4 (W13), not here.

## Tile and menus (F-00)

The tile needs `production.manage` or `production.confirm` (the office side of the production template; every
member may read runs through the API). Live: Opérations › Ordres de fabrication, Rebut (the Inventaire screen,
`stock.view_movements`), **Consommations à valider** (Mosaid, `production.confirm`), **Atelier en direct** (Mosaid);
Produits › Produits, Variantes de produit (the Inventaire product screens), **Produits fabriqués** (Mosaid: products
and their steps). Hidden action: the run's Vue d'ensemble (`/a/fabrication/vue-ensemble?run=<id>`, F-03).
Replica-only: Ordres de déconstruction (stub list), Nomenclatures (stub list), Analyse de la production, Paramètres.
The three Mosaid entries make the Opérations / Produits dropdowns longer than the reference's (accepted, (c)).

## Missing ops (exact contracts proposed)

| Screen | Missing | Contract |
|---|---|---|
| F-30 / F-31 Nomenclatures | bills of materials (components, quantities, units per product) | table `product_components (company_id, product_id, item_id, unit_id, qty numeric(14,3) > 0, position)`; `boms.list` (every member · read): `ListQuery{ filters: [archived], groupBys: [product], searchFields: [product], sortFields: [product] }` -> rows `{ productId, productName, lineCount }`; `boms.get { productId }` -> `{ productId, lines: [{ id, itemId, itemCode, itemName, unitId, unitCode, qty: Decimal }] } \| null`; `boms.save` (catalog.edit · write · not stepUp): `{ productId, lines: [{ id?: Id \| null, itemId, unitId, qty: PositiveQty }] (max 200) }` -> `{ lineIds: Id[] }` (lines left out are deleted; same pattern as products.save_steps). Then the run form's Composants tab can show "À consommer" = qty × run quantity from the server. Until then: stub list. |
| F-01 Nouveau | a retry-safe create | `runs.create` + `clientEventId: Id` (pattern 0052: same id + same content -> the same run id; other content -> invalid_event). Today a network failure after the insert and a click on Enregistrer again would make a second run; the form never retries on its own. |
| F-01 list | Source, UdM, Activité suivante, printed number | `runs.list` row + `projectName: string \| null`, `unitCode: string` (the stock item's base unit, null without item), `activityState` (as orders.list, 0057), `displayNumber` (e.g. `OF-2026-0001`, the 0056 rule; ours shows `2026/0001`). Read only, no migration for the first two. |
| F-01 views | Calendar / Tableau croisé dynamique / Graphique / Activity; footer total of Quantité | `runs.calendar` (as orders.calendar), `runs.aggregate` (rows product / status / month, measure count + quantity), totals on `runs.list` (`ListTotals` + qtySum). Drawn in the switcher of the reference only (refViews). |
| F-40 Analyse de la production | the analysis | `runs.aggregate` (above). Replica-only "not built" page. |
| F-02 Annuler | cancel a run | `runs.cancel { runId, reason }` (production.manage): open -> cancelled when no confirmed line and no step time (else `run_not_cancellable`). The cancelled state is shown as the server has it. |
| F-02 project | attach / change the project of an existing run | `runs.assign_project { runId, projectId }` wrapping `app.assign_run_to_project` (0023, projects.assign_run). Today the project is chosen at creation only. |
| F-02 Clôturer | a batch for a batch-tracked output | the close sends no `outputBatchId`; the server answers `batch_required` in plain words. Next: a batch picker on `batches.list` (op exists; web step). |
| Steps to decide | step taps the server flagged (past event, long interval) | `steps.to_decide` (production.confirm · read): `[] { eventId, runId, stepId, employeeId, kind, deviceAt, serverAt, checkReason }`; `steps.decide` exists. Until then a run with such a tap cannot be closed (`run_not_closable`) and the office cannot see why; the banner "à vérifier" shows on the run. |
| Consommations | the run number on a line | `usages.to_confirm` row + `runNumber`, `runYear`, `itemCode`, `itemName`, `unitCode`, `locationName` (read). Today the page joins items.list / units.list / locations.list / employees.faces and the newest 80 runs (an older run shows "Ouvrir l'ordre"). |
| Produits fabriqués Nouveau | a product needs its picture | the shared form has no picture box that uploads; `products.save` refuses a create without `photoPath`. Nouveau is a stub; a product is renamed / linked / archived here and its steps added with "Ajouter une étape" (picture + name). Next: a picture box in FormView (shared, W12 set-up screens) or a create dialog. |
| Produits fabriqués steps | reorder by drag | the shared lines editor has no drag handle; `products.save_steps` takes the order. Steps keep their order today; a step left out is deactivated. A line added with the editor's "Ajouter un produit" link (shared wording) is refused before any call (no picture). |

## Shared view gaps (engines frozen, noted only)

- The empty state of a live list is the generic "Aucune donnée à afficher": the reference's F-01 / F-30 / F-10
  titles ("Aucun ordre de fabrication trouvé. Créons-en un.") need `emptyHelp` on a live list (ListView, shared).
- The form's smart buttons are drawn for a saved record only: F-04 shows "Vue d'ensemble" on a new MO (ours: not).
- One lines table per form: the run's step times are on the Vue d'ensemble page, not a second tab.
- The lines editor's add link says "Ajouter un produit" on every form.

## Event ids

None of the Fabrication writes takes a `clientEventId` in the contract (runs.create / close / set_abnormal,
usages.confirm / reject / reverse, products.save / save_steps): no event id is made in the web. The state stops a
replay (a second close answers `run_not_closable`, a second decision `already_decided`: the screen reads again and
says it). The step picture upload keeps its file id for the dialog (same bytes again = same file).

## Gates (2026-11-18, full `e2e:replica` run on port 4196 after the rebase on feature/plan-4b-web: 67 passed, 0 failed; gate 2 ran only where a reference was on this PC: the Fabrication screens)

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| F-01-mo-list-all | pass | 7.0 % | 10.2 % | — (whole: 4 invented runs vs 7 cancelled MOs, Lancer 100 vs 88 (a), no footer total, no activity clocks (c), systray (b)) |
| F-02-mo-form-cancelled | pass | 10.9 % | 36.7 % | (c) steps Brouillon › En cours › Fait vs Confirmé, pager 1 / 1 vs 1 / 7 (a), bookmark / systray (b), our smart-button icon (d); whole: field rows (Date de début / Temps passé vs planned dates, no forecast button), our lines' columns (Sens / Proposé / Consommé) and the chatter inside the frame |
| F-04-mo-new-form | pass | 17.0 % | 43.3 % | (c) no Vue d'ensemble button on a new record (shared form draws smart buttons for saved records), En cours vs Confirmé, bookmark / systray (b); whole: no Date planifiée / Fin / Responsable avatar (no planned dates or user on a run), no Composants / Divers tabs on a new run, À fabriquer on the saved run only |

Gate 3: `e2e/fabrication.spec.ts` (9 tests x desktop + phone), 6 desktop baselines in `e2e/__screenshots__/fabrication.spec.ts/`.

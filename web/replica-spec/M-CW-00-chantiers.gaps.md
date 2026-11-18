# M-CW-00 Chantiers — gaps (CW1, 2026-11-18)

Mosaid only: no Odoo reference (the construction plan §7 copies PR-01 / PR-02 / PR-10 patterns). Gates 1 and 2 do
not apply; gate 3 = our own baselines in `e2e/__screenshots__/chantiers.spec.ts/` (desktop + phone):

| Id | Screen | Baseline |
|---|---|---|
| M-CW-01 | Chantiers kanban (PR-01 pattern) | `M-CW-01-kanban` (desktop, phone) |
| M-CW-02 | Chantiers list (PR-02 pattern) | — (generic list, covered by the vitest list) |
| M-CW-10 | Chantier form: fields, tabs Lots · Équipe · Stock du chantier · Demandes · Intervenants; smart buttons Projet · Demandes · Équipe | `M-CW-10-form` (both), `M-CW-10-lots` (desktop), `M-CW-10-store` (both) |
| M-CW-11 | Nouveau chantier dialog (project or new name, city, address, store mode, lots) | `M-CW-11-create` (desktop) |
| M-CW-20 | Demandes de matériaux list | `M-CW-20-requests` (desktop) |
| M-CW-21 | Demande form: Commander · Transférer · Refuser | `M-CW-21-request-form` (both) |
| M-CW-22 | Phone request: Quoi ? · Article · − qty + · unit · Photo · Autre article · Envoyer | `M-CW-22-request` (both) |
| M-CW-30 | Sur le chantier (the chief's phone page): Demander · Demandes · Stock | `M-CW-30-terrain` (both) |

Ids: M-CH-00 is already the Vérification app's spec id, so the construction screens take M-CW-*.

## Stubs (replica build only)

- Stock du chantier, "Reçu et utilisé" rows: **Annuler la réception** (verdict C1 ruling 2: `stock.reverse` of the
  `site_direct` row, then `receipts.cancel`, one button for a holder of `stock.correct` + `purchases.post`). Drawn
  inert: the contract has no link from a `site_direct` row (its `sourceId` is the receipt MOVEMENT) to the receipt
  document, and `receipts.get` lines carry neither their line id nor their movement id.

## Missing ops / fields (asked of the API lane), exact contract

1. **Construction pack setting** (plan §7, verdict C1 ruling 4): the Chantiers tile and the Chef de chantier role
   in the roles screen show only when it is on. Today the tile follows `sites.view` (an owner of a workshop sees
   it). Ask: `meCompany` output `+ constructionPack: z.boolean()`; `company.set_construction_pack` input
   `z.strictObject({ on: z.boolean() })`, output `Ok`, owner only (forbidden_role). The web then adds the flag to the
   app's visibility (shared registry: one `when` on AppDef) and the admin lane hides template `chef_chantier`.
2. **Direct receipt cancel in one step** (preferred): `site_stock.cancel_direct_receipt` input
   `z.strictObject({ clientEventId: Id, receiptId: Id, reason: z.string().trim().min(1).max(500) })`, output `Ok`,
   `stepUp: true`, needs `stock.correct` + `purchases.post`; reverses every `site_direct` row of the receipt's
   movements and cancels the receipt in ONE transaction (no half-done state). Fallback (web does both steps):
   `receipts.get` lines `+ stockMovementId: Id.nullable()` and `stock.moves` input `+ sourceIds: z.array(Id).max(200).nullable().default(null)`.
3. `stock.on_hand` / `stock.moves` input `+ locationId: Id.nullable().default(null)`: the site store is read today by
   searching the store's NAME (`search: { field: 'location' }`) and keeping its id's rows in the page (80 rows at
   most; another store whose name contains this one's is read and dropped).
4. `chantiers.list` is not `shop: true`: a chief on a shop-enrolled site phone (not his own login) cannot list his
   sites; `site_requests.*` are shop-safe. Either mark `chantiers.list` / `chantiers.get` shop or confirm that the
   chief always uses his own login (plan C-6 says he does).
5. Kanban card: no progress bar / head-count / last photo on the generic card (PR-01 note of the plan): the
   progress is in the subtitle ("Avancement 45 %"). Head-count today and last photo wait for C2a / C3.
6. Shared view (not ours): the kanban's "Nouveau" ignores the list's `createNeeds` (Projets has the same); a chief
   who taps it gets the dialog and `forbidden_role` from the server.

## Not built in CW1 (by the plan)

Contrat, Bilan by lot, Journal, Pointage, Matériel, Sous-traitants, Documents tabs; Analyse and Configuration menus;
`chantiers.assign_lot` (tag a cost row with a lot: C8 with the Bilan by lot); editing a lot's name / planned
amount after creation (`project_lots.save` with an id: only create is on screen).

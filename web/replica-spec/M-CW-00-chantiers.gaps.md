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

None left. "Annuler la réception" (verdict C1 ruling 2) is a real button since `stock.moves` rows carry `receiptId`
(2026-11-19): see item 2.

## Missing ops / fields (asked of the API lane), exact contract

1. **Construction pack setting** (plan §7, verdict C1 ruling 4): the Chantiers tile and the Chef de chantier role
   in the roles screen show only when it is on. Today the tile follows `sites.view` (an owner of a workshop sees
   it). Ask: `meCompany` output `+ constructionPack: z.boolean()`; `company.set_construction_pack` input
   `z.strictObject({ on: z.boolean() })`, output `Ok`, owner only (forbidden_role). The web then adds the flag to the
   app's visibility (shared registry: one `when` on AppDef) and the admin lane hides template `chef_chantier`.
2. **Done and wired.** `site_stock.cancel_direct_receipt` (0104) + `stock.moves` row `receiptId: Id.nullable()` (the receipt of
   a `receipt` / `receipt_line` / `site_direct` row, found through `receipt_lines`; null otherwise and for a reader without
   `purchases.view`; read only, no migration: the read is SQL inside the API registry). The web shows "Annuler la réception"
   per "Reçu et utilisé" row for a holder of stock.correct AND purchases.post on an open site: confirm dialog with a
   required reason, PIN by the API client (stepUp), one clientEventId while the write is pending (events.ts, the money.tsx
   rule), and plain sentences for `stock_moved_after` ("Ce matériel a déjà été utilisé, compté ou transféré après la
   réception — annulation impossible."), `already_decided` and `document_linked`. Not done: a row of an already cancelled
   receipt is still listed (the server answers `already_decided`); `stock.moves` has no "reversed" flag to hide it.
3. **Done (0104), wired:** the store tab reads `stock.on_hand` / `stock.moves` with the store's exact `locationId`
   (no name search, no client filter); a pager shows past 80 rows.
4. **Decided (lead, 0104): stays closed to the site phone** (the phone lists its sites with `attendance.my_sites`).
   Was: `chantiers.list` is not `shop: true`: a chief on a shop-enrolled site phone (not his own login) cannot list his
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

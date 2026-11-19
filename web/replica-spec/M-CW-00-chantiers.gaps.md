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

- Stock du chantier, "Reçu et utilisé" rows: **Annuler la réception** (verdict C1 ruling 2). The server op exists
  since 0104 (`site_stock.cancel_direct_receipt`, input `receiptId`), but the web cannot name the receipt of a row:
  a `site_direct` row's `sourceId` is the receipt MOVEMENT, the receipt movement's `sourceId` is the receipt LINE,
  and no op maps either to the receipt (`receipts.get` lines carry no id, `receipts.list` has no location filter).
  Still drawn inert (replica build only) until item 2 below lands.

## Missing ops / fields (asked of the API lane), exact contract

1. **Construction pack setting** (plan §7, verdict C1 ruling 4): the Chantiers tile and the Chef de chantier role
   in the roles screen show only when it is on. Today the tile follows `sites.view` (an owner of a workshop sees
   it). Ask: `meCompany` output `+ constructionPack: z.boolean()`; `company.set_construction_pack` input
   `z.strictObject({ on: z.boolean() })`, output `Ok`, owner only (forbidden_role). The web then adds the flag to the
   app's visibility (shared registry: one `when` on AppDef) and the admin lane hides template `chef_chantier`.
2. **Done in 0104 except one field.** `site_stock.cancel_direct_receipt` is on the server. Still missing for the
   button: `stock.moves` row `+ receiptId: Id.nullable()` (the receipt of a `receipt_line` / `site_direct` row, null
   otherwise). The web then shows "Annuler la réception" per row (stock.correct + purchases.post), confirm dialog with
   a required reason, PIN by the API client, clientEventId by the money.tsx rule, and `stock_moved_after` said as
   "Ce matériel a déjà été utilisé, compté ou transféré après la réception — annulation impossible."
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

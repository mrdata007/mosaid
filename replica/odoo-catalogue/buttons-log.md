# Buttons — click log

One line per non-navigation click. Times = this PC's clock (it matches the Odoo server's UTC timestamps). Phase-1 times marked ≈ were reconstructed afterwards from two fixed points (session start 00:02, A2 attachment stamped 00:05:04 by the server, tab closed 00:11); from phase 2 on every time is read from the clock. "Check" = the protocol §1.1 nothing-changed check
(record id, statusbar state, newest chatter line hash + message count, smart-button labels/counts, unsaved mark, list pager total).

## Phase 1 — REAL `mon-atelier1.odoo.com` (Odoo 17.0), list A only

List pager total before the session: Commandes à facturer `1-80 / 316`.

| Time | Host | Screen | Button | Result | Check |
|---|---|---|---|---|---|
| ≈00:03 | mon-atelier1.odoo.com | V-03 order (Bon de commande) | Créer une facture (A1) | dialog "Créer les factures" opened | — |
| ≈00:04 | mon-atelier1.odoo.com | dialog | Annuler | dialog closed, nothing created | pass (id, state, 2 msgs/hash, smart "1 Livraison", no unsaved mark) |
| 00:05 | mon-atelier1.odoo.com | V-03-devis quote (Devis) | Envoyer la facture PRO FORMA (A2) | composer "Odoo" opened, then stacked box "Modifier : <client>" | — |
| ≈00:05 | mon-atelier1.odoo.com | stacked box | Ignorer | stacked box closed, composer stays | — |
| ≈00:05 | mon-atelier1.odoo.com | composer | × | composer closed, nothing sent | pass (id, state Devis, 1 msg/hash, no smart buttons, no unsaved mark) |
| ≈00:06 | mon-atelier1.odoo.com | V-03-devis | ⚙ gear (A5) + hover Imprimer ▸ | dropdown + submenu read, no item clicked | — |
| ≈00:06 | mon-atelier1.odoo.com | V-03-devis | click on empty control-panel area | dropdown closed | pass (same 5 values, no open dropdown) |
| ≈00:07 | mon-atelier1.odoo.com | V-11 product form | Imprimer les étiquettes (A4) | dialog "Choisir le modèle d'étiquettes" | — |
| ≈00:07 | mon-atelier1.odoo.com | dialog | Ignorer | dialog closed | pass — note: "before" read showed 0 chatter messages because the chatter had not finished loading; "after" shows 1 message = the product's original creation line (dated 2025), nothing new. id, smart buttons, no unsaved mark identical |
| ≈00:08 | mon-atelier1.odoo.com | C-11 invoice (Comptabilisé, En paiement) | ⚙ gear (A5) + hover Imprimer ▸ | dropdown + submenu read, no item clicked | — |
| ≈00:08 | mon-atelier1.odoo.com | C-11 | click on empty control-panel area | dropdown closed | pass (id, state, 7 msgs/hash, smart "1 Bons de commande", no unsaved mark) |
| ≈00:09 | mon-atelier1.odoo.com | C-30 Pièces comptables list | Nouveau (§1.2, look only) | empty draft form "Pièce comptable brouillon MISC/…" (unsaved mark shows by default on a new record) | — |
| ≈00:09 | mon-atelier1.odoo.com | new form | ↺ Ignorer les changements | back to list, pager `1-80 / 395` unchanged | pass (0 account.move created since session start) |
| ≈00:10 | mon-atelier1.odoo.com | C-20 Factures fournisseurs list | Nouveau (§1.2, look only) | empty draft form "Facture brouillon BILL/…" | — |
| ≈00:10 | mon-atelier1.odoo.com | new form | ↺ Ignorer les changements | back to list, pager `1-17 / 17` unchanged | pass |

End-of-phase-1 database check (read-only `search_count` on records created/written since 23:00 server time):
sale.order 0 · account.move 0 · product.template 0 · res.partner 0 · account.payment 0 · mail.message 0 · mail.mail 0 (nothing sent) ·
**ir.attachment 1** = the PDF Odoo renders when the PRO FORMA composer (A2) opens (`res_model mail.compose.message`, `res_id 0`,
not linked to any order; Odoo's composer clean-up job removes such lost attachments). Not deleted by hand (an undo is a second write).
See the "Observation" block in `buttons-ventes.md`.

Phase 1 closed: the real-account tab was closed at 00:11; it is not reopened in this run.

## Phase 2 — TRIAL `mosaid-test-2.odoo.com`

| Time | Host | Screen | Button | Result | Check |
|---|---|---|---|---|---|
| 00:11 | mosaid-test-2.odoo.com | `/odoo` (navigation only, new tab) | — | redirected to the **login page** (`/web/login`): the trial is signed out in Chrome | — |
| 00:12 | — | — | — | **STOP** (protocol §4 stop condition "a login page"; §0.3 never sign in). Tab closed. No click made in the trial. | n-a |

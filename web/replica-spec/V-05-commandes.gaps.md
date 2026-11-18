# V-05 Commandes (list) and the order form (V-03 order states, V-05-form-order-invoiced) — gaps

Gate 2 (`npm run e2e:replica`, 2026-11-18): **V-05-commandes-list chrome 8.5 % / whole 8.2 %**: systray (b), Numéro 110 vs 73 (a), no Vendeur column (c); **V-05-form-order-invoiced chrome 9.8 % / whole 22.3 %**: systray (b), bookmark (b), pager 1 / 1 vs 10 / 80, our smart-button icons (d); whole screen: address block text (a), the reference's line tooltip and drag handle / extra line columns (c), label "Date de la commande" on one line (no "?" help).

Letters = accepted reasons of plan W-D4b §3.

## List (V-05-commandes-list)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Vendeur column (avatar + name) | shown, 150 wide | not drawn; Client takes the width | (c) no salesperson on a sales order in the database |
| Numéro column | 73 wide (S00974) | 110 (BC-2026-0211) | (a) Mosaid numbering (W10c); Client 37 px narrower, every later column keeps the reference x |
| Date de la commande | date and time | date | (a)/(c) the database keeps an order date, no time |
| Filtres "A faire l'objet d'une vente incitative", "Date de la commande ▸", custom filter | shown | not drawn | (c) no upsell in the database; date filter on lists not built (as V-01) |
| Regrouper par Vendeur / Date de la commande | shown | Client, Statut | (c) orders.list groups by customer / status only |
| Calendar view button | live | stub (replica build), absent in the pilot build | (c) no orders.calendar op (missing op, V4 report) |
| "Rien à facturer" pill | not on the reference page | grey neutral pill | the reference shows a state we have not seen filled; same neutral grey as Annulé |
| Actions: Créer des factures, Annuler | live | stubs | (c) invoicing from orders is V5; no orders.cancel op |
| Systray (red dot, VoIP, Discussion counter, …) | shown | our Discussion + Activités | (b) |
| Rows, amounts, badges | company's orders | invented | (a), masked |

## Form (V-05-form-order-invoiced, V-03 order states)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Every button (Créer une facture, PRO FORMA, Envoyer par email, Aperçu, Annuler, Mettre en devis) | live | stubs: drawn inert in the replica build, absent in the pilot build | (c) invoicing from an order = V5 (À facturer, not_live / check_required dialogs); e-mail needs Ali's OK; no order PDF kind, no orders.cancel / orders.close op (missing ops, V4 report) |
| Smart buttons Livraison N / Factures N | open the documents | drawn with the server's counts, inert | (c) no delivery-note screen (Inventaire) or invoice screen (V5) yet; icons (d) our own drawing |
| Locked order (Odoo "Verrouillé") | — | a closed order shows "Bon de commande" | the database's closed = nothing more expected; no separate step catalogued |
| Pager | 10 / 80 (opened from the list) | 1 / 1 (the gate opens the record by URL) | same widget |
| Knowledge bookmark | shown | not drawn | (b) |
| Date de la commande | datetime with "?" help, label wraps in 160 | date, label on one line | (a)/(c) as V-03 |
| Adresse de facturation / de livraison, Conditions de paiement, Autres informations tab | values | stubs | (c) not stored on orders |
| Lines: drag handle, Qté de conditionnements, Conditionnement, trash, long-name tooltip | shown | not drawn | (c) not in the database; lines of an order are written once (read-only) |
| Livré / Facturé | quantities | orders.get deliveredQty / invoicedQty | — (base units of the item; the Quantité column is in the line's unit) |
| Tracking of the line amounts | — | the server's amounts only | the database computes every amount |

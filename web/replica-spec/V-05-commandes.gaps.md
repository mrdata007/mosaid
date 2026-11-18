# V-05 Commandes (list) and the order form (V-03 order states, V-05-form-order-invoiced) — gaps

Gate 2 (`npm run e2e:replica`, 2026-11-18, re-run after plan 4b Brief W, lock as Odoo: numbers unchanged, the setting is off in the gate as in the reference account): **V-05-commandes-list chrome 8.5 % / whole 8.2 %**: systray (b), Numéro 110 vs 73 (a), no Vendeur column (c); **V-05-form-order-invoiced chrome 9.8 % / whole 22.3 %**: systray (b), bookmark (b), pager 1 / 1 vs 10 / 80, our smart-button icons (d); whole screen: address block text (a), the reference's line tooltip and drag handle / extra line columns (c), label "Date de la commande" on one line (no "?" help).

Letters = accepted reasons of plan W-D4b §3.

## List (V-05-commandes-list)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Vendeur column (avatar + name) | shown, 150 wide | not drawn; Client takes the width | (c) no salesperson on a sales order in the database |
| Numéro column | 73 wide (S00974) | 110 (BC-2026-0211) | (a) Mosaid numbering (W10c); Client 37 px narrower, every later column keeps the reference x |
| Date de la commande | date and time | date | (a)/(c) the database keeps an order date, no time |
| Filtres "A faire l'objet d'une vente incitative", "Date de la commande ▸", custom filter | shown | not drawn | (c) no upsell in the database; date filter on lists not built (as V-01) |
| Regrouper par Vendeur / Date de la commande | shown | Client, Statut | (c) orders.list groups by customer / status only |
| "Rien à facturer" pill | not on the reference page | grey neutral pill | the reference shows a state we have not seen filled; same neutral grey as Annulé |
| Actions (selection): Créer des factures, Annuler | live | stubs | (c) invoicing from orders is V5; a cancel of many orders at once is not an op (one order at a time, on its form) |
| Graph / pivot with no status filter | every status | the server leaves cancelled orders out (0058, `p_hide_cancelled`); "Annulé" picked by hand still shows them; the web sends the picked filters as they are (`aggregateFilters` removed) | addendum A3: a cancelled order is not a sale (as quotes since 0049) |
| "Verrouillé" | a yes / no beside the status | the same (0059 `locked`), shown as the pill on the form; no list column / filter yet | Odoo shows no mark on list rows; a "Clôturée" status remains only for old closed rows |
| Systray (red dot, VoIP, Discussion counter, …) | shown | our Discussion + Activités | (b) |
| Rows, amounts, badges | company's orders | invented | (a), masked |

## Form (V-05-form-order-invoiced, V-03 order states)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Aperçu | live | **live**: PDF kind `order` ("Bon de commande", BC number, line-unit quantities, ANNULÉ when cancelled), tab opened in the click | — |
| Annuler | live | **live** on open, unlocked orders (orders.cancel, sales.manage, no PIN): dialog "Annuler la commande BC-… de … ?" / "Elle garde son numéro. Un bon de livraison en brouillon est annulé avec elle." (buttons Annuler la commande / Retour); invalid_transition reloads; document_linked says "Un bon de livraison ou une facture existe déjà pour cette commande." | — (0058 cancels draft notes with the order) |
| Verrouiller / Déverrouiller | header buttons after Annuler, no dialog; Verrouiller only with the setting "Verrouiller les ventes confirmées" | **the same** (plan 4b Brief W): Verrouiller (orders.lock) on open unlocked orders when `me.company.lockConfirmedOrders`; Déverrouiller (orders.unlock) in that place on a locked order, Annuler gone; sales.manage, no PIN, disabled while sending, invalid_transition reloads | — ; with the setting off (reference account, gates) the form is the catalogued V-03 |
| "Verrouillé" pill + padlock, sheet top end | shown on a locked order | grey pill (secondary colours) with our padlock | **not captured** (trial sign-in blocked): sizes `--o-lock-badge-*` and colours `--o-color-lock-badge-*` provisional; cataloguer to measure on a locked order |
| Gear "Clôturer" (orders.close) | — | **removed** (plan 4b ruling); the gear is back to the catalogued stubs | orders.close stays in the contract; it returns with the delivery screens as "Solder le reliquat" |
| Créer une facture, PRO FORMA, Envoyer par email | live | stubs: drawn inert in the replica build, absent in the pilot build | (c) invoicing from an order = V5; PRO FORMA wording to be checked by the accountant; e-mail needs Ali's OK |
| Mettre en devis (cancelled order) | live | inert drawing in the replica build, absent in the pilot build; **never** live | ruling (b): a cancelled order keeps its BC number; a new deal = a new quote |
| Smart buttons Livraison N / Factures N | open the documents | drawn with the server's counts, inert | (c) no delivery-note screen (Inventaire) or invoice screen (V5) yet; icons (d) our own drawing |
| Pager | 10 / 80 (opened from the list) | 1 / 1 (the gate opens the record by URL) | same widget |
| Knowledge bookmark | shown | not drawn | (b) |
| Date de la commande | datetime with "?" help, label wraps in 160 | date, label on one line | (a)/(c) as V-03 |
| Adresse de facturation / de livraison, Conditions de paiement, Autres informations tab | values | stubs | (c) not stored on orders |
| Lines: drag handle, Qté de conditionnements, Conditionnement, trash, long-name tooltip | shown | not drawn | (c) not in the database; lines of an order are written once (read-only) |
| Livré / Facturé | quantities | orders.get `deliveredLineQty` / `invoicedLineQty` (the line's unit, as Quantité; computed by the server) | — |
| Tracking of the line amounts | — | the server's amounts only | the database computes every amount |

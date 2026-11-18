# V5 À facturer — gaps (V-08, V-09, Créer les factures R-A1, draft invoice C-11)

Letters = accepted reasons of plan W-D4b §3. Gate 2 numbers: see the V5 table in `README.md`.

## V-08 Commandes à facturer (list)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Facet | none (action domain) | none: `to_invoice` sent as an implicit filter | — |
| Nouveau | absent | absent (`noCreate`) | — |
| Vendeur column, Numéro 73 wide | shown | not drawn, Numéro 110 | (c) / (a) as V-05 |
| Activity view | live | stub (replica build) | (c) the activity view lists all sales-order activities, not only orders to invoice |
| Optional-columns icon y | 117 | 115.75 (not compared) | the reference's icon sits 1 px under the header's centre; V-05 passes only because its control panel is 1 px taller |
| Selection "Créer des factures" | wizard | **live**: the same dialog, one draft per order, one clientEventId per order kept for the whole loop, a per-order result list (made / refused with the reason) | — |
| Systray | shown | ours | (b) |

## R-A1 Créer les factures (dialog)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Facture normale | live | **live**: invoices.create_from_deliveries on the order's posted delivery notes not invoiced yet | see "Service lines" below |
| Acompte (pourcentage) / (montant fixe) | live (amount fields) | drawn disabled + "Bientôt" | (c) no deposit invoice in the database (verdict A3 V5-14; MP3b décomptes first) |
| Header height | 57 (read from the JPEG) | 58.2 (p 16 + 25.2 + hairline; not compared) | same G-13 dialog as Planifier une activité |
| Primary button width | 192 | 193.1 (text width; not compared) | (a) font rendering |
| Event id | — | made when the dialog opens, reused by "Réessayer"; the button is blocked from the first click | verdict A3 web brief |
| Service lines | invoiced on ordered qty | refused in plain words ("Lignes de service : …") | **missing API field**: `orders.get` lines carry no order-line id, so `invoices.create` cannot name the order line (`salesOrderLineId`); a draft without it would never count as invoiced |

## C-11 Facture client (draft / posted)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Navbar | Comptabilité app | Ventes app (the invoice opens from the order, no Comptabilité app yet) | (c) Comptabilité = W3 |
| Breadcrumb | "Factures clients / Facture brouillon F-202303009" | "Factures clients / Brouillon" | (a) a Mosaid draft has no number until Confirmer |
| Title | F-202303009 | Brouillon (draft) / FA-2026-0012 (posted) | (a) |
| Bookmark, Nouveau | shown | bookmark not drawn; Nouveau stub (replica build) | (b); invoices are made from an order or delivery notes |
| invoicing_live notice | — | warning line under the statusbar while the company has not switched invoicing on (Mosaid: "the lock shown"); the gate runs with invoicing live, as the reference account | (a) |
| Confirmer refusals | — | `not_live` and `check_required` each answered by a plain-French dialog (check_required offers "Demander la vérification" = invoices.request_check) | — |
| Numériser le document, Envoyer & Imprimer, Enregistrer un paiement | live | stubs (replica build) | (c) no OCR / e-mail; payments = Comptabilité W3 |
| Avoir | dialog: Motif affiché sur l'avoir · Journal · Date d'extourne; Extourner · Extourner et créer une facture · Ignorer | **live** (V5-fix): dialog "Avoir" with one sentence, Extourner = credit_notes.create of every line (lineId), Ignorer; Motif / Journal / Date not drawn, "Extourner et créer une facture" stub (replica) | (c) no reason / journal field on a credit note, date = the server's today; no op to re-invoice |
| Remettre en brouillon | live | never drawn | posted invoices are immutable (`invoices_immutable`): the correction is a credit note |
| Lines: Compte, Distribution analytique, drag handle, Ajouter une ligne / section / note | shown | not drawn; lines read-only | (c) no ledger; editing a draft waits for `invoices.update` (A3b part 1) |
| Adresse de livraison, Arrêter … somme de, N° Commande, Bon Livraison N°, Référence du paiement, Journal, Conditions de paiement | values | stubs (replica build) | (c) amount in words = V9-7 (accountant); payment terms = typed due date (V5-16) |
| Écritures comptables, Autres informations tabs | live | stubs | (c) no ledger |
| Ribbon PARTIEL / EN PAIEMENT / PAYÉ, Montant dû, "Payé le …" lines | shown | from `paymentState` / `openCentimes` / `payments`; **null without payments.view: nothing drawn, never 0** | sizes of the ribbon provisional (read from the JPEG) |
| Smart button "Bons de commande 1" | opens the order | opens the order (live link) | our icon (d) |

## V-09 Ventes incitatives

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Faded sample rows behind the help box | shown | header only | (c) no upsell rule in the database (V5-15): the list is always empty |
| Illustration | smiling_face.svg | our own drawing (masked inside) | (d) |
| Help text | "… Odoo vous recommande …" | "… Mosaid vous recommande …" | (a) |
| Vendeur column | shown | not drawn | (c) as V-05 |

## Bons de livraison à facturer (Mosaid, no reference)

Not in the Odoo Ventes menu: added under À facturer because `deliveries.list` `to_invoice` is the other way to invoice
(several notes of one customer -> one draft). Rows do not open (no delivery-note screen before Inventaire). Not gated.

# V-03 / V-04 quote form — gaps

| Element | Reference | Ours | Why / when |
|---|---|---|---|
| Adresse de facturation / de livraison, Conditions de paiement | editable many2one | stubs (replica build) | not stored on quotes in the database |
| Date de la commande (datetime) | shown on orders | "Date du devis" (date) | the database dates a quote when it is sent |
| Envoyer par email, Envoyer la facture PRO FORMA | live | stubs | sending e-mail needs Ali's OK and a mail service |
| Créer une facture | live | stub | invoicing from an order arrives with S2 |
| Smart buttons (Livraison, Factures) | shown | none | no delivery / invoice link ops yet |
| Produits optionnels, Autres informations tabs | live | stubs | not in the database |
| Line sections, notes, Catalogue | live | stubs | lines have no section / note type in the database |
| Livré, Facturé, Qté de conditionnements, Conditionnement columns | shown | not drawn | not in the database |
| Totals while editing | recomputed live | the saved totals; edited lines show "—" until saved | the database computes every amount |
| Date field calendar popover | opens under the field | typing only (own dd/mm/yyyy text widget, W10b-6) | the popover is built once the cataloguer has measured it (W10b-9) |
| Chatter under the sheet | live | not yet | W12 |

## W10b gate 2 lines (letters = accepted reasons of plan W-D4b §3)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Record number of a draft (title, breadcrumb) | S00965 | Brouillon | (a)/(c) the database numbers a quote when it is sent or confirmed |
| Knowledge bookmark icon before the pager | shown | not drawn | (b) Odoo-only app (Connaissances) |
| Pager | 60 / 80 (opened from the list) | 1 / 1 (the gate opens the record by URL) | same widget; the reference state was opened from the list |
| Smart button Livraison 1 (confirmed and cancelled orders) | shown | none | (c) delivery link ops arrive with S2 |
| Mettre en devis (cancelled) | shown | not drawn | Fable ruling (task D): a cancelled quote stays read-only, no "Mettre en devis" |
| Créer une facture, Envoyer par email, PRO FORMA | live | stubs | (c) invoicing from an order: S2; e-mail needs Ali's OK and a mail service |
| Annuler on a confirmed order | live | stub | (c) quotes.cancel cancels quotes only; order cancellation is not an op yet |
| Date de la commande (datetime) on orders | shown with "?" help | "Date du devis" (date) | (c) the database dates a quote when it is sent |
| Autres informations tab content (V-03-form-devis-state reference is on that tab) | Vendeur, Équipe, … groups | masked below the tab strip; our Autres informations tab is a stub | (c) not in the database |
| Lines: Qté de conditionnements, Conditionnement, Livré, Facturé columns; long product names wrapping | shown | not drawn | (a) data / (c) not in the database |
| Address block text | company's customer | invented customer | (a) |

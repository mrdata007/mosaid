# V-03 / V-04 quote form — gaps

| Element | Reference | Ours | Why / when |
|---|---|---|---|
| Customer address block + ICE under the name | shown | name only | customer details on the form: next form pass (customers.list has address/ICE) |
| Adresse de facturation / de livraison, Conditions de paiement | editable many2one | stubs (replica build) | not stored on quotes in the database |
| Date de la commande (datetime) | shown on orders | "Date du devis" (date) | the database dates a quote when it is sent |
| Envoyer par email, Envoyer la facture PRO FORMA | live | stubs | sending e-mail needs Ali's OK and a mail service |
| Confirmer from "Devis" | draft -> order in one step | "Marquer comme envoyé", then Confirmer | quotes.accept needs a sent quote (quotes.send numbers and dates it) |
| Créer une facture | live | stub | invoicing from an order arrives with S2 |
| Smart buttons (Livraison, Factures) | shown | none | no delivery / invoice link ops yet |
| Produits optionnels, Autres informations tabs | live | stubs | not in the database |
| Line sections, notes, Catalogue | live | stubs | lines have no section / note type in the database |
| Livré, Facturé, Qté de conditionnements, Conditionnement columns | shown | not drawn | not in the database |
| Totals while editing | recomputed live | the saved totals; edited lines show "—" until saved | the database computes every amount |
| Date input | dd/mm/yyyy text | the browser's date field (its format follows Windows) | native picker kept for now |
| Chatter under the sheet | live | not yet | W12 |

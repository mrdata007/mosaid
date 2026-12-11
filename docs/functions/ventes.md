# Ventes
> **Test des fonctions â€” 2026-12-11** Â· commit testÃ© `8af909836` (main du 2026-12-11) Â· âœ… 90 Â· âŒ 1 Â· âš ï¸ 1 Â· â€” 15

Menu: **Commandes** (Devis et commandes / Commandes / Clients / Relances / Mes clients) Â· **Ã€ facturer** (Commandes Ã  facturer / Commandes faisant l'objet d'une vente incitative / Bons de livraison Ã  facturer) Â· **Produits** (Produits / Variantes de produit / Listes de prix) Â· **Analyse** (Ventes / Vendeurs / Clients) Â· **Configuration** (ParamÃ¨tres / Limites de remise / PortÃ©e des vendeurs / Zones de livraison / Alerte de crÃ©dit / UnitÃ©s de mesure â€º CatÃ©gories d'unitÃ©s de mesure, Conditionnements, Codes-barres d'emballage)

Source: `origin/main` (web/src/apps/registry.ts `VENTES`, web/src/apps/ventes/*, i18n/fr/ventes.json). Tile "Ventes" (indigo). No plan lock on any Ventes entry (only some ComptabilitÃ© entries are Pro).

## How to read this file
- **App rights**: the tile opens for `sales.view` (the office) or `sales.own` (a rep: only "Mes clients"). Each screen has its own right, given in its heading.
- **"stub" / replica only** = drawn in the replica build (VITE_REPLICA=1, to compare with Odoo) but hidden in the pilot / live build, never backed by data. They are listed so nothing is missed; the live user does not see them.
- **Menu entries that exist only in the replica build** (not reachable in live, even by URL): Ã‰quipes commerciales (Commandes group), Produits (Analyse group, "Analyse des produits de la vente"), Ã‰quipes commerciales (Configuration), Bons de commande â€º Modes d'expÃ©dition / Ã‰tiquettes, Produits â€º Attributs / CatÃ©gories de produits. All are empty stub lists (no table in the database). Paiements en ligne (Fournisseurs de paiement, Modes de paiement) is a dead "drop" entry: drawn inert in the replica build only, nothing behind it.
- **Common list screen** (every list below unless said): search box with facets (Filtres, Regrouper par, Favoris, "Ajouter un filtre personnalisÃ©", "Enregistrer la recherche actuelle"), column picker "Colonnes optionnelles", pager, view switcher "Changer de vue", sortable headers, row click opens the record, "Nouveau" (when the create right is held), selection checkboxes with "Imprimer" when the list has a PDF, and the gear menu **Actions**: Exporter (downloads the list), Importer des enregistrements / Importer et imports rÃ©cents (only lists with an import target and the import right). "Dupliquer" and "Supprimer" in the gear menus are replica stubs. When a list has â‰¤ 6 rows a small "Autres Ã©crans Â· Ventes" link strip appears.
- **Common record screen**: breadcrumb, record pager "n / total", statusbar, action buttons, gear menu, chatter "Discussion" (Envoyer un message, Note, ActivitÃ©s, PiÃ¨ces jointes, abonnÃ©s). Save bar: Enregistrer / Annuler les modifications; leaving with edits asks "Modifications non enregistrÃ©es" (Rester sur la page / Ne pas enregistrer / Enregistrer).
- **AperÃ§u** (every document form): opens an in-app preview "tel que votre client le verra" (no public link) with TÃ©lÃ©charger (PDF), Imprimer, and "Retour en mode Ã©dition". "Accepter et signer" / "Refuser" there are replica stubs.
- **PIN**: since the 2026-12-04 reduction a PIN is asked only on rare high-stakes ops or above an amount (see the dialog notes). The code comments that still say "PIN" for posting an invoice are older than that.

---

## Devis et commandes â€” Devis  (route /a/ventes/devis)
Needs `sales.view`. Views: Liste (default), Kanban, Calendrier, Tableau croisÃ© dynamique, Graphique, ActivitÃ©.
List columns: NumÃ©ro (DV-â€¦; a draft shows "Brouillon"), Date de crÃ©ation, Date du devis (hidden by default), Client, ActivitÃ©s, Montant hors taxes (hidden), Taxes (hidden), Total, Statut (pill: Devis / Devis envoyÃ© / Bon de commande / RefusÃ© / ExpirÃ© / AnnulÃ©), Expiration (hidden).
Tabs above the list "Filtrer par Ã©tat": Tous / Brouillon / EnvoyÃ© / AcceptÃ© / RefusÃ© / ExpirÃ© (the last as "RefusÃ© / ExpirÃ©").
Filters: Mes devis (default on), Devis, Devis envoyÃ©, Bons de commande, RefusÃ©s, ExpirÃ©s. Group by: Client, Statut. Search fields: Client, NumÃ©ro. Page size 80; default sort date desc.
Buttons on the list: **Nouveau** (`sales.manage`) â†’ /a/ventes/devis/new (blank quote form). Selection: **Imprimer** (quote PDF); "CrÃ©er des factures" is a stub. Gear menu Actions: Exporter; stubs (replica only): Saisie des revenus courus, Annuler les devis, CrÃ©er les factures, Marquer le devis comme envoyÃ©.
Kanban card: customer, total, "number date", activity clock, status pill. Calendar: one chip per quote by date ("Client (NumÃ©ro)"). Pivot / Graphique: dimensions Client, Statut, Date du devis : Mois / AnnÃ©e; measures Montant hors taxes, Taxes, Total, Nombre. ActivitÃ© view: planned activities on quotes ("Planifier une activitÃ©").

### Record: Devis â€” states: Devis (Brouillon) â†’ EnvoyÃ© â†’ Bon de commande (acceptÃ©); side states RefusÃ©, ExpirÃ©, AnnulÃ©
Statusbar steps: Devis Â· EnvoyÃ© Â· Bon de commande; extra: RefusÃ©, ExpirÃ©, AnnulÃ©. Title = number, or "Nouveau" / "Brouillon". Fields: Client (required; type to find; "CrÃ©er Â« Nom Â»" if you may create customers; read-only once saved), address block under the name (address, city, "ICE : â€¦"), Projet (only on a quote made from a won tender, read-only), Expiration (date), Date du devis (read-only), Vendeur (read-only, when known), stubs: Adresse de facturation, Adresse de livraison, Conditions de paiement. Tabs: **Lignes de la commande**, Produits optionnels (stub), Autres informations (stub).
Lines (editable on a draft): Produit (type to find, or scan a barcode + EntrÃ©e), Description, QuantitÃ©, UdM, QtÃ© de conditionnements and Conditionnement (optional columns, read-only), Prix unitaire, Rem.% (optional, shown), TVA, Hors taxes. A new quote opens with one empty starter line (ignored on save if untouched). Under the lines: the price proposal ("Calcul du prixâ€¦" / "Votre remise maximale sous le prix proposÃ© : n %"), button **Remise** (put one % on all lines: dialog Remise â€º "Sur toutes les lignes de commande" â€º Appliquer / Ignorer), "Ajouter un produit"; section / note / catalogue links are stubs. Totals: Montant hors taxes, TVA, Total.
Notices above the sheet: orange credit alert (customer at/over limit; warning only), red "BloquÃ© (crÃ©dit)" strip if the customer is on credit hold, late-payer banner ("Client en retard de paiement : n j â€” montant en retard"), VAT-2026 banner if a line still has 7 % / 14 %, Calculateur link, and after Confirmer the **Â« Fait â€” et ensuite ? Â»** panel (see Flows).

| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Enregistrer / Annuler les modifications | draft or new quote, `sales.manage` | `quotes.create` / `quotes.update`; prices of changed lines are fetched first (`prices.for_line`: price list, customer prices, rules); refused if a line is under the proposed price by more than the person's limit ("Remise refusÃ©eâ€¦") or a retired VAT rate is used | same record; a new quote gets its id | âœ… |
| Envoyer par e-mail | state Devis (primary) and EnvoyÃ©, `sales.manage` | opens dialog "Envoyer le devis par e-mail" (see Dialogs); sending a draft numbers it and marks it EnvoyÃ© | state EnvoyÃ© | âœ… |
| Envoyer la facture pro forma | state Devis, and Bon de commande | stub (replica only) | â€” | â€” not in live: replica stub (absent from the live toolbar) |
| Confirmer | Devis (secondary) / EnvoyÃ© (primary), `sales.manage` | `quotes.confirm`: numbers a draft, accepts it and makes the sales order in one step. Refused (409 `credit_hold`) while the customer is on credit hold; credit limit only warns. Sets the next-step panel | same record becomes "Bon de commande"; smart button "Bon de commande" appears | âœ… |
| AperÃ§u | every state | in-app preview of the document | preview screen | âœ… |
| Annuler | Devis and EnvoyÃ©, `sales.manage`; asks "Annuler le devis â€” Le devis passera Ã  l'Ã©tat Â« AnnulÃ© Â». Continuer ?" | `quotes.cancel` | state AnnulÃ© (read-only) | âœ… |
| CrÃ©er la facture | state Bon de commande with an order, `sales.manage` | opens the order â†’ invoice dialog (CrÃ©er les factures) on the quote's order | draft invoice (see Flows) | âœ… |
| Annuler (grey) | state Bon de commande | stub (cancelling an order is done on the order) | â€” | â€” not in live: replica stub |
| Bon de commande (smart button) | after confirm | opens the sales order | Ventes â€º Commandes â€º that order | âœ… |
| Calculer avec le Calculateur de devis | new quote, `calc.use` | opens Calculateur with the customer handed over; "Faire le devis" there comes back to a new quote | Calculateur â€º Calculs | âœ… |
| Ouvrir le calcul / DÃ©tacher du calcul / Annexe du devis (PDF) | quote made from a calculation (Ouvrir: draft or sent; DÃ©tacher: draft, `sales.manage`; Annexe: `sales.view`) | open the linked calculation; make it an ordinary quote (`calc.detach_quote`); file the calculation's annex PDF with the quote's documents | Calculateur â€º Calculs ?id= / same record | â€” needs a quote made from a calculation (Calculateur tester); absence on a manual quote verified |
| Calculer cette offre | manual draft quote, `sales.view`, not linked | `calc.create` (origin quote_copy) with the quote's lines as free lines; quote unchanged | Calculateur â€º Calculs ?id= | âœ… |
| Imprimer (gear) | saved quote | server quote PDF | PDF | âœ… |
| Marquer le devis comme EnvoyÃ© (gear) | draft, `sales.manage` | `quotes.send`: numbers and dates it today, no e-mail | state EnvoyÃ© | âœ… |
| Marquer comme refusÃ© (gear) | state EnvoyÃ©, `sales.manage` | `quotes.refuse` (a lost quote is not a cancelled one) | state RefusÃ© | âœ… |
| Dupliquer / Supprimer / Partager (gear) | saved quote | stubs (replica only) | â€” | â€” not in live: replica stubs (absent from the live gear) |

States: **AcceptÃ©** quote stays on screen as "Bon de commande"; **AnnulÃ©**: only Envoyer la facture pro forma (stub) and AperÃ§u; **RefusÃ© / ExpirÃ©**: only AperÃ§u. A 409 "already decided" (done elsewhere meanwhile) reloads the quote and says "Ce devis a dÃ©jÃ  Ã©tÃ© confirmÃ© : bon de commande â€¦".

---

## Devis et commandes â€” Commandes  (route /a/ventes/commandes) â€” title "Bons de commande"
Needs `sales.view`. Views: Liste, Kanban, Calendrier, Tableau croisÃ© dynamique, Graphique, ActivitÃ©.
Columns: NumÃ©ro (BC-â€¦), Date de la commande, Client, ActivitÃ©s, Montant hors taxes (hidden), Montant Ã  facturer (hidden), Total, Statut de la facture (Ã€ facturer / EntiÃ¨rement facturÃ© / Rien Ã  facturer), Statut (hidden: Bon de commande / ClÃ´turÃ©e / AnnulÃ©). Filters: Mes commandes, Ã€ facturer. Group by: Client, Statut. Search: Client, NumÃ©ro. Pivot / Graphique dimensions: Client, Statut, Date de la commande : Mois / AnnÃ©e; measures Montant hors taxes, Taxes, Total, Nombre.
Buttons: **Nouveau** (`sales.manage`) â†’ starts a new quote (/a/ventes/devis/new): an order is born from a quote. Selection: **CrÃ©er des factures** (`sales.manage`) â†’ dialog CrÃ©er les factures on the chosen orders (one draft per order). Gear: Exporter; "Annuler" is a stub.

### Record: Bon de commande â€” states: Bon de commande (open, optionally VerrouillÃ©) â†’ ClÃ´turÃ©e (old rows) / AnnulÃ©
Statusbar: Devis Â· EnvoyÃ© Â· Bon de commande; extra ClÃ´turÃ©e, AnnulÃ©. Read-only form (lines are written once by the database). Fields: Client (opens the customer card), Date de la commande, Vendeur, stubs for addresses / terms. Lines: Produit, Description, QuantitÃ©, **LivrÃ©**, **FacturÃ©**, UdM, (QtÃ© de conditionnements / Conditionnement optional), Prix unitaire, Rem.% (optional), TVA, Hors taxes; totals. Pill "VerrouillÃ©" when locked. Orange credit alert / red credit-hold strip while open.

| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| CrÃ©er une livraison | open order with something left to deliver, `sales.manage` (primary when nothing to invoice) | dialog "CrÃ©er une livraison": per line quantity to send (pre-filled with what is left, never more) from the default warehouse ("Emplacement d'origine"); `deliveries.create` makes a DRAFT delivery note, stock moves only when it is validated in Inventaire. Refused while customer is on credit hold at validation | opens the draft delivery note in Inventaire â€º Livraisons | âœ… |
| CrÃ©er une facture | invoice status Ã€ facturer, `sales.manage` (primary) | dialog CrÃ©er les factures: "Facture normale" (Acompte (pourcentage) / Acompte (montant fixe) are disabled, "BientÃ´t"); `invoices.createâ€¦` makes a draft invoice from the lines ready to invoice (ordered or delivered quantities per product policy) | draft invoice (opens it) | âœ… |
| Envoyer la facture pro forma | Ã€ facturer; also on cancelled | stub | â€” | â€” not in live: replica stub |
| Envoyer par e-mail | open order | stub | â€” | â€” not in live: replica stub on the order form |
| AperÃ§u | every state | preview ("Bon de commande") | preview | âœ… |
| Annuler | open, unlocked, `sales.manage`; asks "Annuler la commande {n} de {client} ?" (keeps its number; a draft delivery note is cancelled with it) | `orders.cancel`; refused if a posted delivery or an invoice exists ("Un bon de livraison ou une facture existe dÃ©jÃ â€¦") | state AnnulÃ© | âœ… |
| Verrouiller | open, unlocked, only if ParamÃ¨tres â€º "Verrouiller les ventes confirmÃ©es" is on, `sales.manage` | `orders.lock` (no dialog; cancel disabled while locked) | pill VerrouillÃ© | âœ… |
| DÃ©verrouiller | locked | `orders.unlock` | unlocked | âœ… |
| Mettre en devis | cancelled | stub (never built: a new deal = a new quote) | â€” | â€” not in live: stub on cancelled orders |
| Devis (smart button) | order born from a quote | opens the quote | Ventes â€º Devis | âœ… |
| Livraison / Livraison n (smart) | â‰¥ 1 delivery note, needs `stock.view_movements` + `sales.view` | one note opens it, several open the customer's list | Inventaire â€º Livraisons | âœ… |
| Factures n (smart) | â‰¥ 1 invoice | one opens it, several open the customer's invoices | Ventes â€º Factures (route /a/ventes/factures) | âœ… |
| Imprimer (gear) | saved | order PDF (ANNULÃ‰ mark if cancelled) | PDF | âœ… |
| Dupliquer / Supprimer / Partager (gear) | â€” | stubs | â€” | â€” not in live: replica stubs (absent from the live gear) |
"Nouveau" on the order form starts a new quote.

---

## Devis et commandes â€” Clients  (route /a/ventes/clients)
Needs `partners.view` (list); same screen is **Contacts â€º Contacts** (see contacts.md) and **ComptabilitÃ© â€º Clients**. Views: Kanban (default), Liste. Kanban card: name, city, picture (company / person), initials, activity clock, counters "Ventes n" and "Factures n" (only with `sales.view`, only when > 0). List columns: Nom, TÃ©lÃ©phone, E-mail (stub), Vendeur (stub), ActivitÃ©s, Ville, Pays (stub). Filters: Particuliers, SociÃ©tÃ©s, ArchivÃ© (archived hidden unless chosen). Group by: Ville. Search: "Nom, tÃ©lÃ©phone, ICE ou ville" (default), Nom, TÃ©lÃ©phone, Ville, ICE. Buttons: **Nouveau** (`partners.edit`), Gear: Exporter, Importer (customers import). Empty state offers "Importer depuis Excel".

### Record: Client â€” states: actif / ArchivÃ©; Checker status banner (En attente du ContrÃ´leur / RefusÃ© par le ContrÃ´leur)
Top radio "Type": Particulier / SociÃ©tÃ©. Title field Nom (required, e.g. "Menuiserie Atlas"). Fields: Adresse, Ville, ICE (15 digits, with hint "NÃ©cessaire pour confirmer une facture Ã  une sociÃ©tÃ©"), Identifiant fiscal (IF), RC, Ville du RC (tribunal), Patente (TP), Raison sociale, TÃ©lÃ©phone, DÃ©lai de paiement (jours) (note if > 120 days: see the accountant). Save: creates / updates the customer; any change to a legal field (raison sociale, ICE, IF, RC, ville RC, patente, adresse, ville, type) goes to the ContrÃ´leur (VÃ©rification) â€” toast "EnregistrÃ©. Les informations lÃ©gales sont envoyÃ©es au ContrÃ´leur pour vÃ©rification." / "Client crÃ©Ã©. Ses informations sont envoyÃ©es au ContrÃ´leur pour vÃ©rification."
Smart buttons (when `sales.view`): **Devis** (all quotes of the customer), **Ventes n** (orders), **Factures n** (posted invoices), **Projets** (Projets list searched on the customer).
Tabs (existing customer only): **Ventes & achats** (block "Ventes": Vendeur â€” `customers.set_salesperson`, `sales.manage`; Zone and Note de visite â€” `customers.set_visit`, `partners.edit`; Enregistrer; then for `sale_prices.view`: Liste de prix selector, "Prix du client" table Produit / UnitÃ© / Prix / Valable jusqu'au with "Ajouter un prix" and "Supprimer le prix" for `pricelists.manage`), **ComptabilitÃ©** (`payments.view`; "Limites de crÃ©dit": Limite de crÃ©dit, Jours de retard max., Enregistrer for `credit.manage` â€” may ask PIN; "CrÃ©dit du client" card: Factures ouvertes, ChÃ¨ques et LCN en attente, LivrÃ© non facturÃ©, Commandes ouvertes, Acomptes et avoirs, Encours total, colour green / orange / red), **E-mails** (`partners.view`; E-mail, Langue FranÃ§ais / Ø§Ù„Ø¹Ø±Ø¨ÙŠØ©, "Ne pas envoyer d'e-mails automatiques", Enregistrer â€” `partners.edit`), **Espace client** (`portal.manage`; "Contacts autorisÃ©s sur l'espace client": Nom du contact, Adresse e-mail, Langue de l'espace, **Inviter sur l'espace client** â†’ confirmation card "VÃ©rifiez bien l'adresse avant d'inviter" â†’ **Confirmer et envoyer l'invitation** / Annuler; per contact **RÃ©voquer**; "DerniÃ¨res consultations" log; banner if the portal is off company-wide).
Gear menu (**Actions**): Archiver / DÃ©sarchiver (`partners.edit`), **Bloquer le client** / **DÃ©bloquer le client** (`credit.manage`: dialog "Motif" required â†’ Bloquer / DÃ©bloquer, Annuler, RÃ©essayer; may ask PIN; effect: while held, orders cannot be confirmed nor delivered, quotes / invoicing of delivered goods / payments stay possible), Dupliquer, Supprimer (stubs). When on hold a red strip "BloquÃ© (crÃ©dit)" shows reason, since-date, who, with **DÃ©bloquer** (`credit.manage`).

---

## Devis et commandes â€” Relances  (route /a/ventes/relances)
Needs `collection.view`. Page (shared with ComptabilitÃ© â€º Clients â€º Relances): "Relances clients" â€” one card per customer in late payment, largest debt first, days-late badge, last reminder date. Per card: **Partager** (share the fixed-template message, logged), **Email** (`collection.send`; preview dialog "AperÃ§u de l'e-mail de relance" with Destinataire, Objet, PDF of posted invoices attached; **Envoyer l'e-mail**), **Pause** (dialog Motif de la pause + Jusqu'au) / **Reprendre**. Off state "Les relances ne sont pas activÃ©es" with "RÃ©glages des relances" (ParamÃ¨tres â€º E-mails automatiques). Details in comptabilite.md.

---

## Devis et commandes â€” Mes clients  (route /a/ventes/mes-clients) â€” the rep's phone screen
Needs `sales.own`; online only; phone width first; uses only `rep.*` ops (never a cost or a credit amount).
1. **Cards**: search box "Rechercher un client"; one card per customer (name, open balance "Solde ouvert : â€¦", colour, red "BloquÃ© (crÃ©dit)" badge + reason when held). Empty: "Aucun client â€” Le bureau vous attribue vos clients." Which customers appear is set in Configuration â€º PortÃ©e des vendeurs.
2. **Customer page** (?c=): lists "Devis" and "Commandes" of that customer (status chips Brouillon / EnvoyÃ© au bureau / EnvoyÃ© au client / ConfirmÃ© / Clos; orders En cours / TerminÃ©e / AnnulÃ©e), **Nouvelle commande**, back "Mes clients".
3. **Draft / "Nouvelle commande"** (?c=â€¦&q=new or ?q=quote): "Ajouter un produit" (search "Rechercher un produit"), per line Moins / Plus / Retirer, unit, quantity, price proposed from the price list (or "Pas de prix : voir le bureau"), discount (refused above the rep's limit: "Remise au-delÃ  de votre limite"), totals "Total HT â€¦ Â· TTC â€¦". Buttons **Enregistrer le brouillon** (`rep.quote_create` / `rep.quote_update`) and **Envoyer au bureau** (`rep.quote_submit`: no number, the office confirms: "EnvoyÃ© au bureau : il le confirmera."). A held customer shows the red strip: still can draft and send. Read-only ("Lecture seule") once sent.
Goes to: the office then finds the quote under Devis (confirm there). unclear: whether a submitted rep draft is marked in the Devis list â€” the web side only shows the state chip "EnvoyÃ© au bureau" on the rep's own screen.

---

## Ã€ facturer â€” Commandes Ã  facturer  (route /a/ventes/a-facturer)
Needs `sales.view`. Same data as Commandes with the filter "Ã€ facturer" always on (not shown as a facet), no Nouveau. Views in order: Liste, Calendrier, Graphique, Tableau croisÃ© dynamique, Kanban (ActivitÃ© is a replica stub). Same columns / filters (Mes commandes) / group-by as Commandes. Empty state "Rien Ã  facturer â€” Les commandes confirmÃ©es dont les livraisons ne sont pas encore facturÃ©es apparaissent ici."
Buttons: selection **CrÃ©er des factures** (`sales.manage`) â†’ CrÃ©er les factures dialog (one draft per chosen order, with per-order result lines "Facture brouillon crÃ©Ã©e â€” Ouvrir" or the refusal "DÃ©jÃ  facturÃ© ou brouillon existant." etc.; one result opens the invoice at once; a failed one offers RÃ©essayer â€” same event ids, nothing created twice). A row opens the order form (with its CrÃ©er une facture).

## Ã€ facturer â€” Commandes faisant l'objet d'une vente incitative  (route /a/ventes/ventes-incitatives)
Needs `sales.view`. Always empty list (no upsell rule in the database) with the help box "Aucune vente incitative Ã  rÃ©aliser." and the two explanation paragraphs. No buttons. Counts as a stub-like informational screen.

## Ã€ facturer â€” Bons de livraison Ã  facturer  (route /a/ventes/livraisons-a-facturer)
Needs `sales.view`. Mosaid's own screen: posted delivery notes not yet on a live invoice. Columns NumÃ©ro, Date de livraison, Client, Statut (Brouillon / ValidÃ© / AnnulÃ©); filter "Mes bons de livraison"; group by Client; search Client, NumÃ©ro. Empty: "Aucun bon de livraison Ã  facturer".
Buttons: selection **CrÃ©er une facture** (`sales.manage`) â†’ dialog CrÃ©er les factures on the chosen notes: one draft invoice from the notes (`invoices.create_from_deliveries`; all notes must be the same customer, else "Ces bons de livraison sont de clients diffÃ©rentsâ€¦"). A row opens the delivery note form (Inventaire's form shown here) â€” its own buttons are in inventaire.md.

---

## Produits â€” Produits  (route /a/ventes/produits)
Needs `sales.view`. Views: Kanban (default), Liste. A product = a stock item. List columns: â˜… (stub), Nom du produit, RÃ©fÃ©rence interne, Ã‰tiquettes de modÃ¨le de produit (stub), Prix de vente (`sale_prices.view`), CoÃ»t (`costs.view`), En stock, PrÃ©vu (stub), UnitÃ©. Kanban card: photo, name, "En stock : qty unit". Filter: ArchivÃ© (archived hidden otherwise). Group by: UnitÃ© de mesure. Search: "Nom, rÃ©fÃ©rence ou code-barres", Produit, RÃ©fÃ©rence interne. Buttons: **Nouveau** (`catalog.edit`), gear Exporter, Importer (items import; the empty state offers "Importer depuis Excel").

### Record: Produit â€” no states (actif / archivÃ©)
Header: â˜… (stub), "Nom du produit" (required), photo box, stub check boxes "Peut Ãªtre vendu / Peut Ãªtre achetÃ© / Peut Ãªtre insÃ©rÃ© dans une note de frais", smart buttons Documents, EntrÃ©e/Sortie, Nomenclature, StratÃ©gies de rangement (+ Plus menu: Points qualitÃ©, Vendu) â€” all stubs (replica only). Buttons RÃ©approvisionner, Imprimer les Ã©tiquettes: stubs.
Tabs: **Informations gÃ©nÃ©rales** (Type de produit Stockable / Service / Consommable; Politique de facturation QuantitÃ©s commandÃ©es / QuantitÃ©s livrÃ©es, with help text; UnitÃ© de mesure (locked after any stock movement: "L'unitÃ© de mesure est fixe aprÃ¨s un mouvement de stock."); UdM achat (stub); Prix de vente "par unitÃ©" with HT/TTC hint (`sale_prices.view`); Taxes Ã  la vente (20 %/10 %/0 %, retired rates flagged); CoÃ»t (`costs.view` to see, `costs.edit` to change; average stock cost shown under it); CatÃ©gorie de produit; RÃ©fÃ©rence interne (required once saved); Code-barres (stub); Ã‰tiquettes (stub)); **Attributs et variantes** (stub); **Vente** (saved product only: "Conditionnements" â€” tags "Carton de 12" with ratio, "Ajouter un conditionnement" / "Modifier le conditionnement" / Retirer (unit, Contient, LibellÃ©, Ventes / Achats flags), link **â†’ Codes-barres**, "Codes-barres" list with Ajouter / retirer, "Poids" Enregistrer; all `catalog.edit`; refused if a document already uses the unit); **Inventaire** (En stock, Stock minimum, Suivi par lots); **Stock par entrepÃ´t** (saved product, per-store breakdown, costs only with the cost rights); **ComptabilitÃ©** (stub).
Gear: **Archiver / DÃ©sarchiver** (`catalog.edit`), Dupliquer, Supprimer (stubs). Save = `items.save` (only changed keys).

## Produits â€” Variantes de produit  (route /a/ventes/variantes)
Needs `sales.view`. Same stock items (one item = one variant). Views: Liste (default), Kanban. Columns: RÃ©fÃ©rence interne, Nom, Valeurs de la variante (stub), Prix de vente, CoÃ»t, En stock, PrÃ©vu (stub), UnitÃ©. Same filters, search, **Nouveau**, form as Produits.

## Produits â€” Listes de prix  (route /a/ventes/listes-prix)
Needs `sales.view` + `sale_prices.view`. View: Liste (the reference also has Kanban). Columns: Nom de la liste de prix, Par dÃ©faut (pill), Prix (Hors taxes / TTC), ValiditÃ© ("du â€¦ au â€¦"), RÃ¨gles (count). Filter ArchivÃ©; search by name. Buttons: **Nouveau** (`pricelists.manage`).
### Record: Liste de prix â€” states: active / archivÃ©e (banner "Cette liste est archivÃ©e : elle ne s'applique plus.")
Fields: title Nom de la liste de prix ("par ex. Revendeurs"), Liste par dÃ©faut (checkbox; an archived list cannot be default), Prix saisis (Hors taxes / TTC, read-only), Valable du / Valable jusqu'au (start after end refused). Tab **RÃ¨gles**: table Appliquer sur, UnitÃ©, QuantitÃ© min., ValiditÃ©, Prix, Prix aujourd'hui (preview); link **Ajouter une ligne** â†’ dialog "CrÃ©er des rÃ¨gles de liste de prix" (Appliquer: Remise (% sur prix de vente) / Prix fixe (par unitÃ©); Produit, UnitÃ©, QuantitÃ© minimum, Valable du / jusqu'au; **Enregistrer & fermer**, **Enregistrer & crÃ©er**, Ignorer); click a rule = "Modifier la rÃ¨gle"; **Supprimer la rÃ¨gle** (asks, definitive). Gear: Archiver / DÃ©sarchiver, Importer des prix (Excel, `price_rules` import). Needs `pricelists.manage` to write.

---

## Analyse â€” Ventes / Vendeurs / Clients  (routes /a/ventes/analyse-ventes, analyse-vendeurs, analyse-clients)
Needs `sales.view`. Views: Graphique (default) and Tableau croisÃ© dynamique (the reference's "Liste" is not built). Backed by orders.aggregate (sums by the database; cancelled orders left out). Titles: "Analyse des ventes", "Analyse des ventes par vendeur", "Analyse des ventes par client". Filters: Devis (stub), Bons de commande, Date de la commande (365 derniers jours default + months/quarters/years), Ã€ facturer, EntiÃ¨rement facturÃ© (stub). Group by: Vendeur, Client, Statut, Date de la commande (live); Ã‰quipe commerciale, Pays du client, Secteur d'activitÃ© du client, Produit, Variante de produit, CatÃ©gorie de produit (stubs). Measures live: Montant hors taxes Ã  facturer, Total, Total hors taxes, Nombre; stubs: Nombre de lignes, Montant de la remise, Montant hors taxes facturÃ©, Poids brut, QtÃ© Ã  facturer / Ã  livrer / commandÃ©e / facturÃ©e / livrÃ©e, Remise %, Volume. Defaults: Ventes = line chart by month; Vendeurs = bars per salesperson sorted desc; Clients = bars per customer (opens grouped by Client). Controls in the views: bar / line / pie, empilÃ©, croissant / dÃ©croissant, "Inverser les axes", "Tout dÃ©plier", "TÃ©lÃ©charger en Excel (.xlsx)", "InsÃ©rer dans une feuille de calcul" (stub).
**Analyse â€” Produits** (/a/ventes/analyse-produits): replica only, stub (no per-line aggregate).

---

## Configuration â€” ParamÃ¨tres  (route /a/ventes/parametres)
Needs `sales.manage` (writing the live switch needs `company.edit`). Odoo-look settings page with a left list of apps (ParamÃ¨tres gÃ©nÃ©raux, CRM, Ventes, â€¦) and sections: Catalogue de produits, Tarif, Devis & Commandes, ExpÃ©dition, Facturation, Connecteurs. Almost every box is an inert stub (replica only): Variantes, Grille de saisie des variantes, UnitÃ©s de mesure, Envoyer le contenu par e-mail., Conditionnements de produits, Remises, Remises fidÃ©litÃ© & cartes cadeaux, Listes de prix, Compte client, Marges, Valeurs par dÃ©faut, ModÃ¨les de devis, Avertissements de vente, GÃ©nÃ©rateur de devis en PDF, Facture pro forma, Modes de livraison, UPS / DHL Express / FedEx / USPS / Bpost / Easypost / SendCloud / Shiprocket, Politique de facturation, Acomptes, Synchronisation Amazon. Three links inside (Attributs, UnitÃ©s de mesure) are replica stubs.
Live boxes:
| Box | Behaviour | Test |
|---|---|---|
| Verrouiller les ventes confirmÃ©es | the one writable switch (`company.set_lock_confirmed_orders`, `company.edit`): when on, orders confirmed from then on can be locked (button Verrouiller on the order) | âœ… |
| Prix TTC | read-only: shows whether quotes / orders / invoices are typed VAT-included | â€” not tested: no scenario run for this row in this pass |
| Facturation en service | read-only; while off, link "Activer la facturation dans ComptabilitÃ© â€º ParamÃ¨tres" (ComptabilitÃ© â€º Configuration â€º ParamÃ¨tres, where the owner switches it on) | â€” not tested: no scenario run for this row in this pass |
| Taux de TVA | read-only text of the active rates (e.g. "20 %, ExonÃ©rÃ© (0 %)"; "â€¦ (plus en vigueur en 2026)" for 7/14 %) | â€” not tested: no scenario run for this row in this pass |
Buttons: Enregistrer / Annuler.

## Configuration â€” Limites de remise  (route /a/ventes/limites-remise)
Needs `pricelists.manage`. Two tables, **RÃ´les** (RÃ´le, Remise max.) and **Personnes** (Personne, Limite propre, Limite appliquÃ©e): how far below the proposed price each role / person may go. Role without value = 0 %; person without value follows the role; the owner has no limit (not listed); your own row and role are read-only. **Enregistrer** per row (`discount_limits.set`, step-up PIN window). Errors "Le propriÃ©taire n'a pas de limiteâ€¦" etc.

## Configuration â€” PortÃ©e des vendeurs  (route /a/ventes/portee-vendeurs)
Needs `pricelists.manage`. Same layout: **RÃ´les** (RÃ´le, Clients vus: Ses clients / Tous les clients) and **Personnes** (RÃ©glage propre, Effectif: Non rÃ©glÃ© / Comme son rÃ´le). Decides which customers a rep (`sales.own`) sees in Mes clients; the sales office sees all. Enregistrer per row.

## Configuration â€” Zones de livraison  (route /a/ventes/zones-livraison)
Needs `partners.edit`. Table Ordre, Zone, Active; rename / move / archive in place; "Nouvelle zone" + **Ajouter**; **Enregistrer**. Customers take a zone on their form (tab Ventes & achats).

## Configuration â€” Alerte de crÃ©dit  (route /a/ventes/alerte-credit)
Needs `credit.manage`. One field "Orange Ã  partir de â€¦ % de la limite" (1â€“100, default 80), **Enregistrer** (`company.set_credit_warn_pct`, may ask PIN). Warning only: nothing is blocked by the limit.

## Configuration â€” UnitÃ©s de mesure â€º CatÃ©gories d'unitÃ©s de mesure  (route /a/ventes/categories-udm) â€” title "UnitÃ©s de mesure"
Needs `sales.manage` to open; **Nouveau** needs `catalog.edit`. List: UnitÃ© de mesure (code), CatÃ©gorie (stub). Search by code. Row opens the unit form: one field "UnitÃ© de mesure" ("par ex. UnitÃ©, mÂ², kg"), save = `units.save` (create / rename).
## Configuration â€” UnitÃ©s de mesure â€º Conditionnements  (route /a/ventes/conditionnements)
Read-only list of every product packaging: Produit, Conditionnement, Contient, UnitÃ©, Ventes, Achats, Codes-barres. No Nouveau; rows open nothing (edit on the product's tab Vente).
## Configuration â€” UnitÃ©s de mesure â€º Codes-barres d'emballage  (route /a/ventes/codes-barres)
Read-only list: Produit, Code-barres, UnitÃ©. Search Produit / Code-barres. Empty: "Aucun code-barres â€” Les codes-barres se saisissent sur la fiche du produit." The product tab link "â†’ Codes-barres" opens it pre-searched on that product.

### Replica-only stub lists (hidden in live)
Ã‰quipes commerciales (Ventes and Configuration), Modes d'expÃ©dition, Ã‰tiquettes, Attributs, CatÃ©gories de produits: header + blank rows only (columns: Ã‰quipe commerciale / Alias / Chef d'Ã©quipe; Mode de livraison / Fournisseur; Nom de l'Ã©tiquette / Couleur; Attribut / Type d'affichage / Mode de crÃ©ation des variantes; CatÃ©gorie de produit), filter ArchivÃ©, no data.

---

## Screens reached from Ventes but listed in the ComptabilitÃ© menu
**Factures clients** (route /a/ventes/factures, not in the menu; ComptabilitÃ© has the same invoices as Clients â€º Factures). Needs `sales.view`. List only. Title "Factures clients". Tabs: Toutes / Brouillon / Ã€ payer / En retard / PayÃ©e. Columns: NumÃ©ro (or "Brouillon" / "Solde d'ouverture"), Client, Date de facturation, Date d'Ã©chÃ©ance, Montant hors taxes (hidden), Total, Statut du paiement (Non payÃ©es / Partiellement rÃ©glÃ© / En paiement / PayÃ© / SoldÃ© par avoir), Statut (Brouillon / ComptabilisÃ© / AnnulÃ© / Solde d'ouverture). Filters: Mes factures, Brouillon, ComptabilisÃ©, Non payÃ©es, En retard, PayÃ©es. Group by Client, Statut. Search Client, NumÃ©ro, Identifiant du client. **Nouveau** (`sales.manage`) â†’ dialog **Nouvelle facture** (free-form draft: Client with search "Nom, 2 lettres min.", Date de facturation, Date d'Ã©chÃ©ance (proposed from the customer's payment terms), lines Article / LibellÃ© / QuantitÃ© / UnitÃ© / Prix unitaire / TVA, "Ajouter une ligne", totals "RÃ©capitulatif des montants"; **CrÃ©er la facture brouillon** / Annuler; leaving asks Enregistrer le brouillon / Ne pas enregistrer / Rester).

### Record: Facture client â€” states: Brouillon â†’ ComptabilisÃ© (â†’ payment pill Non payÃ©es â†’ Partiellement rÃ©glÃ© / En paiement â†’ PayÃ© / SoldÃ© par avoir); AnnulÃ©. Credit note = "Note de crÃ©dit client"; opening balance = "Solde d'ouverture" (read-only)
Draft: dates and lines editable with `sales.manage` (a line made from a delivery note is read-only; one from an order keeps its item). Ribbon PARTIEL / EN PAIEMENT / PAYÃ‰ / SOLDÃ‰ PAR AVOIR on a posted one. Strip "Montant dÃ» / Ã‰chÃ©ance" and late banner; banner "La facturation n'est pas encore active pour votre sociÃ©tÃ© : cette facture reste un brouillon, sans numÃ©ro." if invoicing is off. Totals include per-rate base / tax when several VAT rates, "PayÃ© le â€¦", "Montant dÃ»".
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Confirmer | draft invoice, `sales.post` (primary) | confirmation sheet "Confirmer cette facture ?" (customer, number it will get, HT / TVA / TTC, "Une fois confirmÃ©e, elle ne peut plus Ãªtre modifiÃ©e ni supprimÃ©e") â†’ `invoices.post`: legal number, accounting entry, stock check. Refusal dialogs: "La facturation officielle n'est pas active" (owner gets "Activer la facturation officielle" link), "VÃ©rification requise avant confirmation" (company / customer / first-invoice checks with "Demander la vÃ©rificationâ€¦" buttons â†’ `invoices.request_check`), "Mentions lÃ©gales manquantes" (with "ComplÃ©ter la fiche du client / de la sociÃ©tÃ©"), "Justifier la TVA Ã  0 %" (Art. 91 / 92 / 94 per 0 % line, "Enregistrer les justificatifs"), "Articles pas encore livrÃ©s" (button **CrÃ©er la livraison et confirmer**: chooses the warehouse, posts delivery + invoice together) | state ComptabilisÃ©; Â« Fait â€” et ensuite ? Â» panel | âœ… |
| AperÃ§u | any | preview with draft mark | preview | âœ… |
| Annuler | draft, `sales.manage`; asks "Annuler la facture brouillon de {client} ?" | `invoices.cancel_draft`; quantities become to-invoice again on the order | state AnnulÃ© | âœ… |
| NumÃ©riser le document | draft | stub | â€” | â€” not in live: replica stub on the draft invoice |
| Envoyer par e-mail | posted invoice, `sales.manage` | dialog "Envoyer la facture par e-mail" (PDF attached) | e-mail sent | âœ… |
| Enregistrer un paiement | posted, something owed (needs `payments.view` to know), `payments.record` | ComptabilitÃ©'s payment dialog allocated to this invoice (`payments.record`; PIN only above the amount threshold) | payment, invoice becomes En paiement / PayÃ© | âœ… |
| TÃ©lÃ©charger XML (UBL 2.1) | posted invoice or credit note (not opening balance), unless the company module "ubl" is off | downloads the e-invoice file; if data is missing a dialog "Le fichier XML ne peut pas Ãªtre crÃ©Ã©" lists what to fix | XML file | âœ… |
| Avoir | posted invoice, `sales.manage` | dialog "Avoir": quantities to credit per line (blank / 0 skips; partial allowed), per item "Retour en stock" (Pas de retour en stock / Retour en stock / Retour en stock (abÃ®mÃ©)) and Lot for lot-tracked items; **Extourner** / **Extourner et crÃ©er une facture** / Ignorer â†’ `credit_notes.create` | draft credit note (opens it) | âœ… |
| Confirmer (credit note) | draft credit note, `sales.post` | "Confirmer cet avoir ?" â†’ `credit_notes.post` (PIN above amount threshold) | posted credit note, customer owes less | âœ… |
| Envoyer & Imprimer, Enregistrer un paiement (credit note) | posted credit note | stubs | â€” | â€” not in live: replica stubs on posted credit notes |
| Facture corrigÃ©e (smart) | credit note | opens the invoice it corrects | invoice | âœ… |
| Bons de commande (smart) | invoice made from an order | opens the order | Ventes â€º Commandes | âœ… |
| Paiement / Paiements n (smart) | invoice with payments, `payments.view` | one opens it, several open the customer's payments | ComptabilitÃ© â€º Paiements | âœ… |
| Imprimer (gear) | saved | invoice PDF | PDF | âœ… |
| Traitement de la TVA Ã  la source (gear) | draft, `sales.manage` | dialog "Retenue de TVA ou justificatif espÃ¨ces" | same | âœ… |
| Justifier la TVA Ã  0 % (gear) | draft with a 0 % line | the exemption dialog | same | âš ï¸ works, but the gear label in the live app is Â« Renseigner les justificatifs Â» (the map said Â« Justifier la TVA Ã  0 % Â») |
| Justifier la TVA en comptabilitÃ© (gear) | posted with a 0 % line missing its justification, `ledger.setup` | historic exemption dialog | same | â€” needs a posted invoice with a 0 % line missing its justification (posting a 0 % line requires one first) and the ledger rights; absence on a normal invoice verified |
| Annuler le lettrage (gear) | any payment still allocated, `payments.record` | `payments.release_allocation` (PIN above amount): the amount becomes due again | invoice reopened | âœ… |
| Dupliquer / Supprimer / Partager (gear) | posted / draft | stubs | â€” | â€” not in live: replica stubs (absent from the live gear) |

---

## Dialogs (shared)
- **CrÃ©er les factures** (orders / delivery notes): radio Facture normale (default) Â· Acompte (pourcentage) and Acompte (montant fixe) disabled "BientÃ´t"; "n commandes choisies"; buttons **CrÃ©er une facture brouillon**, Annuler; result per document (Facture brouillon crÃ©Ã©e â†’ Ouvrir / refusal + Voir les factures); RÃ©essayer / Fermer. Needs `sales.manage`.
- **Envoyer le devis / la facture par e-mail**: shows "De : {sociÃ©tÃ©} via Mosaid", "RÃ©ponse Ã ", Ã€ (customer's e-mail; if none "Ce client n'a pas d'e-mail sur sa fiche" + checkbox "Enregistrer cette adresse sur la fiche client"), Langue du message (FranÃ§ais / Ø§Ù„Ø¹Ø±Ø¨ÙŠØ©), Message, Objet, PiÃ¨ce jointe (PDF), "AperÃ§u de l'e-mail"; **Envoyer** / Annuler / Fermer. Nothing leaves before Envoyer. A draft quote is numbered and marked EnvoyÃ© on sending. Refusals: no company e-mail, daily quota, already sending.
- **CrÃ©er Â« Nom Â»** (quick customer, from the quote's Client field): Nouveau client â€” name, phone, city, type, DÃ©lai de paiement; **CrÃ©er et choisir** / Annuler (needs a role allowed to create customers; goes to the ContrÃ´leur).
- **Â« Fait â€” et ensuite ? Â»** panel (kept 10 min, closed by Fermer or the first button): after a quote is confirmed â†’ CrÃ©er la facture (if `sales.manage`) Â· Retour aux devis; after an invoice is confirmed â†’ Envoyer par e-mail Â· Enregistrer un paiement (if owed and `payments.record`) Â· Retour aux factures; after a payment â†’ Enregistrer un autre paiement Â· Envoyer par e-mail Â· Retour aux factures.

---

## Flows
`Mes clients (rep) --Envoyer au bureau--> Devis (brouillon du reprÃ©sentant) --Confirmer (bureau)--> Commande`
`Devis (Brouillon) --Envoyer par e-mail / Marquer le devis comme EnvoyÃ©--> Devis envoyÃ© --Confirmer--> Commande (Bon de commande, BC-â€¦)  [or --Marquer comme refusÃ©--> RefusÃ©] [or --Annuler--> AnnulÃ©]`
`Devis --Confirmer (directement depuis Brouillon)--> Commande` (numbers + accepts in one step)
`Commande --CrÃ©er une livraison--> Bon de livraison brouillon --Valider (Inventaire)--> stock sort --Bons de livraison Ã  facturer--> CrÃ©er une facture --> Facture brouillon`
`Commande --CrÃ©er une facture--> Facture brouillon --Confirmer--> Facture comptabilisÃ©e (numÃ©ro lÃ©gal, Ã©criture) --Enregistrer un paiement--> Paiement (lettrÃ©) --> PayÃ©`
`Facture comptabilisÃ©e --Avoir--> Avoir brouillon --Confirmer--> Avoir comptabilisÃ© (retour en stock optionnel)` ; `--Annuler le lettrage--> facture de nouveau due`
`Client en retard --> Relances --Partager / Email / Pause--> relance enregistrÃ©e`
`Client --Bloquer le client (credit.manage)--> commandes non confirmables ni livrables --DÃ©bloquer--> normal`
`Produit --Ajouter un conditionnement / code-barres--> Conditionnements / Codes-barres d'emballage (lists)`
`Liste de prix --Ajouter une ligne--> rÃ¨gle ; Client â€º Ventes & achats â€º Liste de prix / Prix du client --> prix proposÃ© dans Devis (prices.for_line)`
Cross-module jumps:
- Devis: Calculer avec le Calculateur de devis / Ouvrir le calcul / Calculer cette offre â†’ **Calculateur â€º Calculs**; a won tender's "CrÃ©er le devis" â†’ new quote prefilled (MarchÃ©s); CRM "Nouveau devis" â†’ this quote form.
- Commande: CrÃ©er une livraison â†’ **Inventaire â€º Livraisons**; smart button Livraison â†’ Inventaire; Factures â†’ Ventes â€º Factures.
- Facture: Enregistrer un paiement / Paiements â†’ **ComptabilitÃ© â€º Paiements**; Activer la facturation â†’ **ComptabilitÃ© â€º ParamÃ¨tres**; "Ouvrir la fiche sociÃ©tÃ©" â†’ ParamÃ¨tres â€º SociÃ©tÃ©; Demander la vÃ©rification â†’ **VÃ©rification**.
- Client: Projets â†’ **Projet â€º Projets** (search by customer); Contacts shows the same form.

---
Counts: ~30 screens (23 live, 6 replica-only stubs/lists, 1 informational empty list), ~165 buttons / links catalogued (incl. dialog buttons and gear items).


---

## RÃ©sultats des tests â€” Ã©crans et fonctions sans tableau

| Ã‰cran / fonction | Test |
|---|---|
| Devis (liste) â€” Liste: lignes + recherche + Nouveau + Exporter | âœ… |
| Commandes (liste) â€” Liste: lignes + recherche + Nouveau + Exporter | âœ… |
| Clients (liste) â€” Liste: lignes + recherche + Nouveau + Exporter | âœ… |
| Produits (liste) â€” Liste: lignes + recherche + Nouveau + Exporter | âœ… |
| Variantes de produit â€” Liste: lignes + recherche + Nouveau + Exporter | âœ… |
| Factures clients (liste) â€” Liste: lignes + recherche + Nouveau + Exporter | âœ… |
| Commandes Ã  facturer â€” Liste: lignes + recherche + Nouveau + Exporter | âœ… |
| Bons de livraison Ã  facturer â€” Liste: lignes + recherche + Nouveau + Exporter | âœ… |
| Devis (liste) â€” Imprimer (sÃ©lection) | âœ… |
| Devis (liste) â€” Onglets Filtrer par Ã©tat (Brouillon / EnvoyÃ© / AcceptÃ© / RefusÃ©) | âœ… |
| Devis (liste) â€” Vues Kanban / Calendrier / Pivot / Graphique | âœ… |
| Clients â€” onglets â€” Ventes & achats / ComptabilitÃ© / E-mails / Espace client | âœ… |
| Clients â€” onglets â€” ComptabilitÃ© â€º Limite de crÃ©dit (Enregistrer) | âœ… |
| Clients â€” onglets â€” Espace client â€º Inviter / RÃ©voquer | âœ… |
| Relances â€” Partager / Email / Pause / Reprendre | âœ… |
| Ã€ facturer â€” CrÃ©er des factures (sÃ©lection de commandes) | âœ… |
| Bons de livraison Ã  facturer â€” CrÃ©er une facture (sÃ©lection) | âœ… |
| Ventes incitatives â€” Liste vide + aide | âœ… |
| Produits â€” fiche â€” Nouveau + Enregistrer + Archiver | âœ… |
| Produits â€” fiche â€” Onglet Vente: Conditionnements / Codes-barres | âœ… |
| Listes de prix â€” Nouveau + rÃ¨gle + Archiver | âœ… |
| Analyse â€” Ventes / Vendeurs / Clients (graphique + pivot + Excel) | âœ… pivot, flip axes and expand work; Â« TÃ©lÃ©charger en Excel (.xlsx) Â» is a replica-only stub (PivotView showStubs), absent from the live build: the map was wrong |
| Configuration â€” Limites de remise (Enregistrer par ligne) | âœ… |
| Configuration â€” PortÃ©e des vendeurs | âœ… the scope is saved as soon as the choice is made: there is no Â« Enregistrer Â» button per row (the map said there was one) |
| Configuration â€” Zones de livraison (Ajouter / Enregistrer) | âœ… |
| Configuration â€” Alerte de crÃ©dit (Enregistrer) | âœ… |
| Configuration â€” UnitÃ©s de mesure (3 Ã©crans) | âœ… |
| Arabe 1280x631 â€” accueil | âœ… |
| Arabe 1280x631 â€” devis-liste | âœ… |
| Arabe 1280x631 â€” devis-fiche | âœ… |
| Arabe 1280x631 â€” commande-fiche | âœ… |
| Arabe 1280x631 â€” facture-brouillon | âœ… |
| Arabe 1280x631 â€” facture-comptabilisee | âœ… |
| Arabe 1280x631 â€” client-fiche | âœ… |
| Arabe 1280x631 â€” client-nouveau | âœ… |
| Arabe 1280x631 â€” crm-pipeline | âœ… |
| Arabe 1280x631 â€” clients-liste | âœ… |
| Arabe 1280x631 â€” dialog-livraison | âœ… |
| Arabe 1280x631 â€” dialog-paiement | âœ… |
| Arabe 1280x631 â€” dialog-confirmer | âœ… |
| TÃ©lÃ©phone 390x844 â€” accueil | âœ… |
| TÃ©lÃ©phone 390x844 â€” devis-liste | âœ… |
| TÃ©lÃ©phone 390x844 â€” devis-fiche | âŒ phone 390x844: the status bar (Devis / EnvoyÃ© / Bon de commande / ExpirÃ©) runs past the right edge and Â« ExpirÃ© Â» is cut off, no scroll hint. Shared status bar (web/src/views): Needs lead. Screenshot docs/functions/shots/ventes/phone-devis-fiche.png |
| TÃ©lÃ©phone 390x844 â€” commande-fiche | âœ… |
| TÃ©lÃ©phone 390x844 â€” facture-brouillon | âœ… |
| TÃ©lÃ©phone 390x844 â€” facture-comptabilisee | âœ… |
| TÃ©lÃ©phone 390x844 â€” client-fiche | âœ… |
| TÃ©lÃ©phone 390x844 â€” client-nouveau | âœ… |
| TÃ©lÃ©phone 390x844 â€” crm-pipeline | âœ… |
| TÃ©lÃ©phone 390x844 â€” clients-liste | âœ… |
| TÃ©lÃ©phone 390x844 â€” dialog-livraison | âœ… |
| TÃ©lÃ©phone 390x844 â€” dialog-paiement | âœ… |
| TÃ©lÃ©phone 390x844 â€” dialog-confirmer | âœ… |
| Mes clients (rep, 390x844) â€” Cartes + recherche + Nouvelle commande + Envoyer au bureau | âœ… |

# Contacts
> **Test des fonctions â€” 2026-12-11** Â· commit testÃ© `8af909836` (main du 2026-12-11) Â· âœ… 12 Â· âŒ 0 Â· âš ï¸ 0 Â· â€” 9

Menu: **Contacts** / **Fournisseurs** / **Configuration** (Ã‰tiquettes de contact / CivilitÃ©s / Secteurs d'activitÃ© / Localisation â€º Pays, Ã‰tats / RÃ©gions, Groupes de pays / Comptes bancaires â€º Banques, Comptes bancaires)

Source: `origin/main` web/src/apps/contacts/{app,screens,config,form}.ts, i18n/fr/contacts.json; the screens reuse Ventes (customers) and ComptabilitÃ© (suppliers) definitions.
Tile "Contacts" (teal). Opens with `partners.view`. No plan lock.

## How to read this file
- **stub / replica only** = drawn only in the replica build (VITE_REPLICA=1), hidden in live, never has data.
- In the live app the menu is only **Contacts** and **Fournisseurs**: the whole **Configuration** group (eight lists) is replica-only (no table in the database for any of them), so a live user does not see it.
- There is no single partner list: the reference's one "res.partner" list is two menu entries because customers and suppliers are separate records in the database. A person who is both customer and supplier exists twice.
- Common list and record behaviour (search facets, Exporter / Importer, pager, chatter, save bar) is described at the top of ventes.md.

---

## Contacts â€” Contacts  (route /a/contacts/contacts)
Needs `partners.view`. It is the **customers**: the same list, kanban and form as Ventes â€º Clients (/a/ventes/clients) and ComptabilitÃ© â€º Clients. Views: Kanban (default), Liste (the reference's Carte view is never built because it writes; ActivitÃ© is a stub).
List: columns Nom, TÃ©lÃ©phone, E-mail (stub), Vendeur (stub), ActivitÃ©s, Ville, Pays (stub). Filters: Particuliers, SociÃ©tÃ©s, ArchivÃ© (archived hidden otherwise). Group by Ville. Search "Nom, tÃ©lÃ©phone, ICE ou ville" (default), Nom, TÃ©lÃ©phone, Ville, ICE. Kanban card: name, city, company / person picture, initials, activity clock, counters "Ventes n" and "Factures n" (shown only with `sales.view` and when > 0); grouped by city the groups come folded.
Buttons on the list: **Nouveau** (`partners.edit`) â†’ blank customer form; gear **Actions**: Exporter, Importer des enregistrements / Importer et imports rÃ©cents (customers import; empty state offers "Importer depuis Excel").

### Record: Contact (client) â€” states: actif / ArchivÃ©; Checker status banner En attente du ContrÃ´leur / RefusÃ© par le ContrÃ´leur
Identical to the Ventes customer form, with two differences: **TÃ©lÃ©phone** applies the contract's phone rule (digits, spaces, a leading +, 8 to 15 digits â€” "TÃ©lÃ©phone invalide : des chiffres, espaces et un + au dÃ©but, 8 Ã  15 chiffres (ex. 06 12 34 56 78 ou +212 6 12 34 56 78)." under the field, and the save is blocked while it is broken; a saved old value left unchanged is never checked), and ICE / IF / RC / Patente show one plain message (e.g. "L'ICE doit avoir 15 chiffres.") instead of a second generic "Nombre invalide". A refused input says "Une valeur n'est pas acceptÃ©e : vÃ©rifiez les champs signalÃ©s."

| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Particulier / SociÃ©tÃ© (top radio "Type") | editing, `partners.edit` | switches the type; a new company copies Nom into Raison sociale | same | âœ… |
| Enregistrer / Annuler les modifications | editing, `partners.edit` | `customers.create` / `customers.update` (only changed keys). A new customer, and any change of raison sociale, ICE, IF, RC, ville du RC, patente, adresse, ville or type, opens a check for the ContrÃ´leur (toast "â€¦envoyÃ©es au ContrÃ´leur pour vÃ©rification") | same record | âœ… |
| Devis (smart) | `sales.view` | all quotes of this customer (every filter off) | Ventes â€º Devis | âœ… |
| Ventes n (smart) | `sales.view` | this customer's orders | Ventes â€º Commandes | âœ… |
| Factures n (smart) | `sales.view` | this customer's posted invoices | Ventes â€º Factures | âœ… |
| Projets (smart) | always | projects searched on the customer | Projet â€º Projets | âœ… |
| Archiver / DÃ©sarchiver (gear) | `partners.edit` | `customers.update active` | record greyed / restored | âœ… |
| Bloquer le client / DÃ©bloquer le client (gear) | `credit.manage` | dialog with required "Motif" â†’ Bloquer / DÃ©bloquer (PIN may be asked): while held, orders cannot be confirmed or delivered | red strip "BloquÃ© (crÃ©dit)" with DÃ©bloquer | âœ… |
| Dupliquer / Supprimer (gear) | â€” | stubs | â€” | â€” not in live: replica stubs (absent from the live gear) |
Tabs (saved customer only): **Ventes & achats** (Vendeur, Zone, Note de visite, Liste de prix, "Prix du client"), **ComptabilitÃ©** (`payments.view`: Limite de crÃ©dit, Jours de retard max., credit card), **E-mails** (`partners.view`: address, language, opt-out), **Espace client** (`portal.manage`: invite / revoke portal contacts). Full detail of each tab and field: ventes.md â€º Clients.

---

## Contacts â€” Fournisseurs  (route /a/contacts/fournisseurs)
Needs `partners.view` and `purchases.view` (the supplier list carries purchase counters). It is the **suppliers**: the same list and form as ComptabilitÃ© â€º Fournisseurs. Views: Kanban (default), Liste (ActivitÃ© is a stub).
List columns: Nom, TÃ©lÃ©phone, ICE, Ville. Filter ArchivÃ©; group by Ville; search as customers. Kanban: name, city, company picture, cities folded when grouped.
Buttons on the list: **Nouveau** (`partners.edit`); gear Exporter, Importer (suppliers import).

### Record: Fournisseur â€” states: actif / ArchivÃ©; Checker banner as customers
Same fields as the customer (Type, Nom, Adresse, Ville, ICE, IF, RC, Ville du RC, Patente, Raison sociale, TÃ©lÃ©phone, DÃ©lai de paiement (jours)) with the same phone and legal-id messages, plus two supplier-only fields in the right column:
- **Date d'attestation de rÃ©gularitÃ© fiscale** (date).
- **Motif du changement de date** â€” appears only when an existing certificate date is changed or cleared; required: **Renouvellement Â· conserver l'ancienne attestation** (offered only when the new date is later than the old one) or **Correction Â· retirer la date erronÃ©e**; saving without it says "Choisissez un renouvellement ou une correction avant d'enregistrer la date."
A notice above the sheet says "Attestation de rÃ©gularitÃ© fiscale manquante." or "â€¦expirÃ©e depuis le {date}." No tabs.
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Enregistrer | editing, `partners.edit` | `suppliers.create` / `suppliers.update`; legal changes open a ContrÃ´leur check | same | âœ… |
| Achats n (smart) | `purchases.view` | purchase orders of this supplier (every state) | Achats â€º Demandes de prix | âœ… |
| Factures n (smart) | `purchases.view` | this supplier's bills | ComptabilitÃ© â€º Factures fournisseurs | âœ… |
| Archiver / DÃ©sarchiver (gear) | `partners.edit` | `suppliers.update active` | record greyed / restored | âœ… |

---

## Contacts â€” Configuration  (replica only, hidden in live)
Eight stub lists, each showing only the column header and blank rows (never data); filter "ArchivÃ©" is inert:
| Entry | Columns | Test |
|---|---|---|
| Ã‰tiquettes de contact | Nom, Couleur | â€” not in live: replica-only stub lists (menu has only Contacts / Fournisseurs) |
| CivilitÃ©s | Titre, AbrÃ©viation | â€” not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Secteurs d'activitÃ© | Nom, Nom complet | â€” not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Localisation â€º Pays | Nom du pays, Code du pays | â€” not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Localisation â€º Ã‰tats / RÃ©gions | Nom de l'Ã‰tat, Code de l'Ã‰tat, Pays | â€” not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Localisation â€º Groupes de pays | Nom | â€” not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Comptes bancaires â€º Banques | Nom, Code BIC (SWIFT), Pays | â€” not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Comptes bancaires â€º Comptes bancaires | Ordre, NumÃ©ro de compte, Banque, Titulaire du compte, Envoyer de l'argent | â€” not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
Routes /a/contacts/etiquettes, civilites, secteurs, pays, etats, groupes-pays, banques, comptes-bancaires.

---

## Flows
`Contacts â€º Nouveau --Enregistrer--> Client (vÃ©rification ContrÃ´leur) --> VÃ©rification â€º Attente (le ContrÃ´leur approuve) --> Client utilisable pour la premiÃ¨re facture`
`Client --Devis (smart)--> Ventes â€º Devis --Confirmer--> Commande --CrÃ©er une facture--> Facture --Confirmer--> Enregistrer un paiement` (see ventes.md)
`Client --Bloquer le client--> commandes bloquÃ©es --DÃ©bloquer le client--> normal`
`Fournisseur --Achats n--> Achats â€º Demandes de prix` ; `Fournisseur --Factures n--> ComptabilitÃ© â€º Factures fournisseurs`
`Client or Fournisseur â€º gear â€º Importer des enregistrements --> import wizard (Importer : Clients / Fournisseurs)`
Cross-module jumps: Projets (customer) â†’ Projet; Ventes / Factures counters â†’ Ventes; Achats / Factures counters (supplier) â†’ Achats / ComptabilitÃ©; "CrÃ©er Â« Nom Â»" in any document's Client field creates a customer here.

---
Counts: 2 live screens (+ their 2 record forms) and 8 replica-only stub lists; ~35 buttons / links catalogued (customer tabs are counted in ventes.md).


---

## RÃ©sultats des tests â€” Ã©crans et fonctions sans tableau

| Ã‰cran / fonction | Test |
|---|---|

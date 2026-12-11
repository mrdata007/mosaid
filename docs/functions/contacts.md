# Contacts
> **Test des fonctions — 2026-12-11** · commit testé `8af909836` (main du 2026-12-11) · ✅ 12 · ❌ 0 · ⚠️ 0 · — 9

Menu: **Contacts** / **Fournisseurs** / **Configuration** (Étiquettes de contact / Civilités / Secteurs d'activité / Localisation › Pays, États / Régions, Groupes de pays / Comptes bancaires › Banques, Comptes bancaires)

Source: `origin/main` web/src/apps/contacts/{app,screens,config,form}.ts, i18n/fr/contacts.json; the screens reuse Ventes (customers) and Comptabilité (suppliers) definitions.
Tile "Contacts" (teal). Opens with `partners.view`. No plan lock.

## How to read this file
- **stub / replica only** = drawn only in the replica build (VITE_REPLICA=1), hidden in live, never has data.
- In the live app the menu is only **Contacts** and **Fournisseurs**: the whole **Configuration** group (eight lists) is replica-only (no table in the database for any of them), so a live user does not see it.
- There is no single partner list: the reference's one "res.partner" list is two menu entries because customers and suppliers are separate records in the database. A person who is both customer and supplier exists twice.
- Common list and record behaviour (search facets, Exporter / Importer, pager, chatter, save bar) is described at the top of ventes.md.

---

## Contacts — Contacts  (route /a/contacts/contacts)
Needs `partners.view`. It is the **customers**: the same list, kanban and form as Ventes › Clients (/a/ventes/clients) and Comptabilité › Clients. Views: Kanban (default), Liste (the reference's Carte view is never built because it writes; Activité is a stub).
List: columns Nom, Téléphone, E-mail (stub), Vendeur (stub), Activités, Ville, Pays (stub). Filters: Particuliers, Sociétés, Archivé (archived hidden otherwise). Group by Ville. Search "Nom, téléphone, ICE ou ville" (default), Nom, Téléphone, Ville, ICE. Kanban card: name, city, company / person picture, initials, activity clock, counters "Ventes n" and "Factures n" (shown only with `sales.view` and when > 0); grouped by city the groups come folded.
Buttons on the list: **Nouveau** (`partners.edit`) → blank customer form; gear **Actions**: Exporter, Importer des enregistrements / Importer et imports récents (customers import; empty state offers "Importer depuis Excel").

### Record: Contact (client) — states: actif / Archivé; Checker status banner En attente du Contrôleur / Refusé par le Contrôleur
Identical to the Ventes customer form, with two differences: **Téléphone** applies the contract's phone rule (digits, spaces, a leading +, 8 to 15 digits — "Téléphone invalide : des chiffres, espaces et un + au début, 8 à 15 chiffres (ex. 06 12 34 56 78 ou +212 6 12 34 56 78)." under the field, and the save is blocked while it is broken; a saved old value left unchanged is never checked), and ICE / IF / RC / Patente show one plain message (e.g. "L'ICE doit avoir 15 chiffres.") instead of a second generic "Nombre invalide". A refused input says "Une valeur n'est pas acceptée : vérifiez les champs signalés."

| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Particulier / Société (top radio "Type") | editing, `partners.edit` | switches the type; a new company copies Nom into Raison sociale | same | ✅ |
| Enregistrer / Annuler les modifications | editing, `partners.edit` | `customers.create` / `customers.update` (only changed keys). A new customer, and any change of raison sociale, ICE, IF, RC, ville du RC, patente, adresse, ville or type, opens a check for the Contrôleur (toast "…envoyées au Contrôleur pour vérification") | same record | ✅ |
| Devis (smart) | `sales.view` | all quotes of this customer (every filter off) | Ventes › Devis | ✅ |
| Ventes n (smart) | `sales.view` | this customer's orders | Ventes › Commandes | ✅ |
| Factures n (smart) | `sales.view` | this customer's posted invoices | Ventes › Factures | ✅ |
| Projets (smart) | always | projects searched on the customer | Projet › Projets | ✅ |
| Archiver / Désarchiver (gear) | `partners.edit` | `customers.update active` | record greyed / restored | ✅ |
| Bloquer le client / Débloquer le client (gear) | `credit.manage` | dialog with required "Motif" → Bloquer / Débloquer (PIN may be asked): while held, orders cannot be confirmed or delivered | red strip "Bloqué (crédit)" with Débloquer | ✅ |
| Dupliquer / Supprimer (gear) | — | stubs | — | — not in live: replica stubs (absent from the live gear) |
Tabs (saved customer only): **Ventes & achats** (Vendeur, Zone, Note de visite, Liste de prix, "Prix du client"), **Comptabilité** (`payments.view`: Limite de crédit, Jours de retard max., credit card), **E-mails** (`partners.view`: address, language, opt-out), **Espace client** (`portal.manage`: invite / revoke portal contacts). Full detail of each tab and field: ventes.md › Clients.

---

## Contacts — Fournisseurs  (route /a/contacts/fournisseurs)
Needs `partners.view` and `purchases.view` (the supplier list carries purchase counters). It is the **suppliers**: the same list and form as Comptabilité › Fournisseurs. Views: Kanban (default), Liste (Activité is a stub).
List columns: Nom, Téléphone, ICE, Ville. Filter Archivé; group by Ville; search as customers. Kanban: name, city, company picture, cities folded when grouped.
Buttons on the list: **Nouveau** (`partners.edit`); gear Exporter, Importer (suppliers import).

### Record: Fournisseur — states: actif / Archivé; Checker banner as customers
Same fields as the customer (Type, Nom, Adresse, Ville, ICE, IF, RC, Ville du RC, Patente, Raison sociale, Téléphone, Délai de paiement (jours)) with the same phone and legal-id messages, plus two supplier-only fields in the right column:
- **Date d'attestation de régularité fiscale** (date).
- **Motif du changement de date** — appears only when an existing certificate date is changed or cleared; required: **Renouvellement · conserver l'ancienne attestation** (offered only when the new date is later than the old one) or **Correction · retirer la date erronée**; saving without it says "Choisissez un renouvellement ou une correction avant d'enregistrer la date."
A notice above the sheet says "Attestation de régularité fiscale manquante." or "…expirée depuis le {date}." No tabs.
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Enregistrer | editing, `partners.edit` | `suppliers.create` / `suppliers.update`; legal changes open a Contrôleur check | same | ✅ |
| Achats n (smart) | `purchases.view` | purchase orders of this supplier (every state) | Achats › Demandes de prix | ✅ |
| Factures n (smart) | `purchases.view` | this supplier's bills | Comptabilité › Factures fournisseurs | ✅ |
| Archiver / Désarchiver (gear) | `partners.edit` | `suppliers.update active` | record greyed / restored | ✅ |

---

## Contacts — Configuration  (replica only, hidden in live)
Eight stub lists, each showing only the column header and blank rows (never data); filter "Archivé" is inert:
| Entry | Columns | Test |
|---|---|---|
| Étiquettes de contact | Nom, Couleur | — not in live: replica-only stub lists (menu has only Contacts / Fournisseurs) |
| Civilités | Titre, Abréviation | — not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Secteurs d'activité | Nom, Nom complet | — not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Localisation › Pays | Nom du pays, Code du pays | — not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Localisation › États / Régions | Nom de l'État, Code de l'État, Pays | — not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Localisation › Groupes de pays | Nom | — not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Comptes bancaires › Banques | Nom, Code BIC (SWIFT), Pays | — not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
| Comptes bancaires › Comptes bancaires | Ordre, Numéro de compte, Banque, Titulaire du compte, Envoyer de l'argent | — not in live: replica-only stub list (the live menu has only Contacts / Fournisseurs; verified) |
Routes /a/contacts/etiquettes, civilites, secteurs, pays, etats, groupes-pays, banques, comptes-bancaires.

---

## Flows
`Contacts › Nouveau --Enregistrer--> Client (vérification Contrôleur) --> Vérification › Attente (le Contrôleur approuve) --> Client utilisable pour la première facture`
`Client --Devis (smart)--> Ventes › Devis --Confirmer--> Commande --Créer une facture--> Facture --Confirmer--> Enregistrer un paiement` (see ventes.md)
`Client --Bloquer le client--> commandes bloquées --Débloquer le client--> normal`
`Fournisseur --Achats n--> Achats › Demandes de prix` ; `Fournisseur --Factures n--> Comptabilité › Factures fournisseurs`
`Client or Fournisseur › gear › Importer des enregistrements --> import wizard (Importer : Clients / Fournisseurs)`
Cross-module jumps: Projets (customer) → Projet; Ventes / Factures counters → Ventes; Achats / Factures counters (supplier) → Achats / Comptabilité; "Créer « Nom »" in any document's Client field creates a customer here.

---
Counts: 2 live screens (+ their 2 record forms) and 8 replica-only stub lists; ~35 buttons / links catalogued (customer tabs are counted in ventes.md).


---

## Résultats des tests — écrans et fonctions sans tableau

| Écran / fonction | Test |
|---|---|

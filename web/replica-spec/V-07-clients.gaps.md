# V-07 Clients (kanban / list) and the customer form (contacts.md K-10 / K-11) — gaps

Gate 2 (`npm run e2e:replica`, 2026-11-18, re-run after verdict V4 Brief B: unchanged, the cards are masked data): **V-07-clients-kanban chrome 12.4 % / whole 11.2 %**: chrome = the reference's "Factures clients" facet in the search box (c, see below), systray (b), the reference's mouse cursor / drop marker (a), our view-button icons (d); whole screen = card tags, counters and clocks (c) and our own picture drawings (d).

Letters = accepted reasons of plan W-D4b §3.

## Kanban / list (V-07-clients-kanban)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Default facet "Factures clients"; filters Factures clients / Factures fournisseurs | shown | not drawn; archived customers are left out without a facet (implicit `active` filter, as the reference hides archived records) | (c) our Clients list is customers only (suppliers are another table): the facet would filter nothing |
| Card tags (pills), e-mail line | shown | not drawn | (c) no tags or e-mail on customers in the database (e-mail comes with the "send by e-mail" work) |
| Card counters ($ sales, invoices) | "$ 125" | our tag / sheet icons + count (salesCount = orders not cancelled, invoiceCount = posted invoices), link colour; not drawn on 0 or when the caller lacks sales.view (null) | (d) own icons; the reference's "$" figure is not catalogued as a count or an amount |
| Activity clock | shown | live from `activityState` | — |
| Card picture | grey building / silhouette (filled) | our own outline building / silhouette, same box; never a photo of a person | (d) own drawing; photoPath is not shown (DECISIONS: no photos of people) |
| List columns Email, Vendeur, Pays | shown | stubs (replica build), absent in the pilot build | (c) not in customers.list |
| List column Activités | shown | live (`activityState`) | — |
| Regrouper par Vendeur · Société · Pays · Format EDI | shown | Ville | (c) customers.list groups by city only; Ville is one of the reference's 66 "select" fields |
| Systray | shown | ours | (b) |
| Names, cities | company's | invented | (a), masked |

## Form (K-10 company / K-11 person)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Smart buttons Réunions · Opportunités · Ventes · Achats · Plus | shown | **Ventes N** and **Factures N** from customers.get (inert until the order list by customer / invoice screens exist; hidden when the count is null) | (b) Réunions / Opportunités (CRM); (c) Achats: customers are not suppliers here |
| Checker status | — | a line above the sheet when the latest check is waiting ("En attente du Contrôleur …") or rejected | Mosaid rule: legal data is checked by the Checker |
| Adresse composite (Rue, Rue 2, Ville, État, Code postal, Pays) | inline inputs | Adresse + Ville | (c) the database keeps one address line and a city |
| Mobile, Email, Site web, Langue, Étiquettes, company many2one (person) | shown | not drawn | (c) not in the database |
| Raison sociale, Identifiant fiscal (IF), Délai de paiement | in tabs / not shown | in the two groups | Moroccan legal fields of the database (0024); Odoo keeps payment terms in "Ventes & Achats" |
| Tabs Contacts & Adresses, Ventes & Achats, Comptabilité, Notes internes | shown | no notebook | (c) not in the database |
| Gear: Archiver | live | live (customers.update active) | — |
| Gear: Dupliquer, Supprimer, SMS, portal, vCard, … | live | Dupliquer / Supprimer stubs, the rest not drawn | (c) / (b) |
| Picture box 90 × 90 (camera +) | upload | drawn building / silhouette, inert, also on Nouveau | ruling V4 §6: no picture field (no photos of people by construction); a company-logo upload is a later decision |
| Nouveau (kanban / list / form) | live | **live**: customers.create without a picture (the API stores a placeholder); toast "Client créé. Ses informations sont envoyées au Contrôleur pour vérification." | — |
| Archived customer | ribbon "Archivé" | read-only, gear "Désarchiver" | ribbon not catalogued |
| Opening a customer | by id | by id (customers.get) | — |
| Legal change (raison sociale, ICE, IF, adresse, ville, société / particulier) | saved | saved; the database opens a Checker check (as from the phones); the toast says it goes to the Contrôleur | — |

# V-07 Clients (kanban / list) and the customer form (contacts.md K-10 / K-11) — gaps

Gate 2 (`npm run e2e:replica`, 2026-11-18): **V-07-clients-kanban chrome 12.4 % / whole 11.2 %**: chrome = the reference's "Factures clients" facet in the search box (c, see below), systray (b), the reference's mouse cursor / drop marker (a), our view-button icons (d); whole screen = card tags, counters and clocks (c) and our own picture drawings (d).

Letters = accepted reasons of plan W-D4b §3.

## Kanban / list (V-07-clients-kanban)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Default facet "Factures clients"; filters Factures clients / Factures fournisseurs | shown | not drawn; archived customers are left out without a facet (implicit `active` filter, as the reference hides archived records) | (c) our Clients list is customers only (suppliers are another table): the facet would filter nothing |
| Card tags (pills), e-mail line, counters ($ sales, invoices), activity clock | shown | name + city only | (c) customers.list has no tags, e-mail, sales / invoice counts or activityState (missing fields, V4 report) |
| Card picture | grey building / silhouette (filled) | our own outline building / silhouette, same box; never a photo of a person | (d) own drawing; photoPath is not shown (DECISIONS: no photos of people) |
| List columns Email, Vendeur, Activités, Pays | shown | stubs (replica build), absent in the pilot build | (c) not in customers.list |
| Regrouper par Vendeur · Société · Pays · Format EDI | shown | Ville | (c) customers.list groups by city only; Ville is one of the reference's 66 "select" fields |
| Nouveau | live | stub (replica), absent (pilot) | (c) customers.create needs a photo path; the web has no picture field yet (V4 report) |
| Systray | shown | ours | (b) |
| Names, cities | company's | invented | (a), masked |

## Form (K-10 company / K-11 person)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Smart buttons Réunions · Opportunités · Ventes · Achats · Plus | shown | none | (b) Réunions / Opportunités (CRM); (c) per-customer sales / purchase counts not in an op |
| Adresse composite (Rue, Rue 2, Ville, État, Code postal, Pays) | inline inputs | Adresse + Ville | (c) the database keeps one address line and a city |
| Mobile, Email, Site web, Langue, Étiquettes, company many2one (person) | shown | not drawn | (c) not in the database |
| Raison sociale, Identifiant fiscal (IF), Délai de paiement | in tabs / not shown | in the two groups | Moroccan legal fields of the database (0024); Odoo keeps payment terms in "Ventes & Achats" |
| Tabs Contacts & Adresses, Ventes & Achats, Comptabilité, Notes internes | shown | no notebook | (c) not in the database |
| Gear: Archiver | live | live (customers.update active) | — |
| Gear: Dupliquer, Supprimer, SMS, portal, vCard, … | live | Dupliquer / Supprimer stubs, the rest not drawn | (c) / (b) |
| Picture box 90 × 90 (camera +) | upload | drawn building / silhouette, inert | (c) no picture field on the web yet; no photos of people |
| Archived customer | ribbon "Archivé" | read-only, gear "Désarchiver" | ribbon not catalogued |
| Opening a customer | by id | customers.list paged until the id is found (at most 25 pages of 80) | missing op customers.get (V4 report) |
| Legal change (raison sociale, ICE, IF, adresse, ville, société / particulier) | saved | saved; the database opens a Checker check (as from the phones); the toast says it goes to the Contrôleur | — |

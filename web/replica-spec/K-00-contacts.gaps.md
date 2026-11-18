# K-00 Contacts — gaps (W12, 2026-11-18)

References: `replica/screens/contacts/K-*.jpg` (Odoo 17, account `mon-atelier1`). Gate specs: `K-01-contacts-kanban`,
`K-02-contacts-list`. Results: see the table in `P-00-parametres.gaps.md` (one W12 run for the three apps).

## By design

- One `res.partner` list in the reference; the database keeps customers and suppliers apart, with no single
  partner list op. The navbar has **Contacts** (customers.list, the Ventes kanban / list / form, V-07) and
  **Fournisseurs** (suppliers.list, the Comptabilité screens, C-18; needs purchases.view). No copy of a partner
  screen: both are the Ventes / Comptabilité definitions (unit test).
- The facets "Factures clients / Factures fournisseurs" (K-01) are not drawn: each list holds one kind (V-07 gaps).
- Carte (K-03) is never built: in the reference it geocodes and writes contacts by itself (catalogue incident).
- Activité (K-04): reference view button only (as V-07).

## Stubs (replica build only)

- Configuration: Étiquettes de contact, Civilités, Secteurs d'activité, Localisation (Pays, États fédéraux, Groupe de
  pays), Comptes bancaires (Banques, Comptes bancaires): no table in the database. Header and blank rows only.
- List columns Email, Vendeur, Pays (not in customers.list, as V-07).

## Missing ops / fields

- A single partner list (customers + suppliers, a "kind" facet) if the one-list look is wanted later.
- Contact tags, titles, sectors, countries / states, banks and bank accounts: no tables (Fable data plan first).

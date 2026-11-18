# V-01-devis-list — gaps (what the reference shows that we do not, or differently)

| Element | Reference | Ours | Why / when |
|---|---|---|---|
| Numéro of a draft quote | a number from creation (S00965 on "Devis" rows) | "Brouillon" | the database numbers a quote when it is sent (no backdating, gap-free); lead decision 2026-11-18 |
| Vendeur column + avatar | salesperson with letter avatar | not drawn | no salesperson on quotes in the database |
| Activités column | clock per row | stub (replica build only) | activities arrive with the chatter (W12) |
| Nouveau | opens a new quote | stub until W11 makes the form | W11 |
| Gear menu, Imprimer, Actions, "Tout sélectionner N" | live | stubs (replica build only) | no import / export / print / batch ops yet |
| Date de création filter (months / quarters / years) | in Filtres | not offered | the quotes op has no date filter enum (contract) |
| Regrouper par Vendeur, Date de la commande; custom group | offered | Client, Statut only | the quotes op groups by customer or status |
| Group pager inside a group | "1-80 / n" per group | first 80 rows of the group | groupKey loads one page per group |

## W10b gate 2 lines (V-01 screens; letters = accepted reasons of plan W-D4b §3)

| Element | Reference | Ours | Reason |
|---|---|---|---|
| Systray: Présences dot, upgrade, VoIP, Studio, Messages / Activités counters | shown | Messages and Activités icons only (stubs), no counters | (b) dropped / (c) W12 |
| Company rows, amounts, avatars | company data | invented rows | (a) |
| Search panel entries (V-01-search-dropdown, -favoris-save) | Filtres: Devis, Bons de commandes, Date de création ▸ (expanded: months, quarters, years); Regrouper par: Vendeur, Client, Date de la commande ▸ | the database's quote states, Client, Statut; no date filter | (c) contract enums (no date filter, no Vendeur) |
| Search toggle while the panel is open | filled (darker) | plain | to measure: the open-state fill is not catalogued (cataloguer, with W10b-9) |
| Optional columns menu (V-01-optional-columns) | 17 columns incl. Date de livraison, Date prévue, Vendeur, Équipe commerciale, Étiquettes, Entrepôt, Statut de la facture, Référence client; scrolls | the 8 columns the database has | (c) not in the database |
| Optional columns menu, widget | a checkbox per column | a checkbox per column (fixed in W10b; was a tick mark) | — |
| Actions menu (V-01-actions-menu-open) | Exporter, Dupliquer, Supprimer with icons; Saisie des revenus courus … | same entries, our own icons, all stubs | (d) icons; (c) no batch ops |
| Teal amounts | text-info on confirmed orders | text-info on "Bon de commande" rows | — |

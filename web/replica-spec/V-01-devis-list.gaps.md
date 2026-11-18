# V-01-devis-list — gaps (what the reference shows that we do not, or differently)

| Element | Reference | Ours | Why / when |
|---|---|---|---|
| Numéro of a draft quote | a number from creation (S00965 on "Devis" rows) | "Brouillon" | the database numbers a quote when it is sent (no backdating, gap-free); lead decision 2026-11-18 |
| Numéro of a numbered quote | S00974 | DV-2026-0974 (server displayNumber; search also takes 2026-974, 974, 0974) | (a) Mosaid numbering, W10c ruling |
| Numéro column width | 73 px (fits S00974) | 110 px, so DV-2026-0211 is not cut; every column after it starts 37 px further right (gate 1 spec updated) | (a) longer number format, W10c ruling |
| Currency | DH | DH (W10c; MAD only in exports and code) | — |
| Refusé badge | not in the reference's data | grey pill like Annulé | W10c ruling |
| Vendeur column + avatar | salesperson with letter avatar | not drawn | no salesperson on quotes in the database |
| Activités column | clock per row (grey = none) | live in both builds from the row's `activityState` (0057): overdue red, today amber, planned green, none grey; 14 px clock | popover on click not built (V-01-actpop, open); clock size read from the JPEG, cataloguer to measure |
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
| Search toggle while the panel is open | filled grey | filled grey #e7e9ed (W10c-7; JPEG samples #e6e9ee / #e9eef5 = the catalogued button grey; gate 1 key on V-01-search-dropdown) | — |
| Header checkbox with some rows ticked | unchecked | unchecked (W10c-7: no "partly" state; checked only when every row of the page is) | — |
| Selection pill "1 sélectionné(s) ×" | teal-light box, bold count, dark-teal text, grey-teal border | same; text #145d60 and border #6d8585 SAMPLED from V-01-selection-bar.jpg (not in the catalogue's tables) | cataloguer to measure and replace in brand-map.css (open) |
| Selected row | bg #d1ecf1, bottom border #bcd4d9 | same, through brand-map.css (gate 1 keys) | — |
| "Ajouter un champ personnalisé" (optional columns menu) | live (Studio) | drop: inert in the replica build, not drawn in the pilot build | (b) Studio |
| Optional columns menu (V-01-optional-columns) | 17 columns incl. Date de livraison, Date prévue, Vendeur, Équipe commerciale, Étiquettes, Entrepôt, Statut de la facture, Référence client; scrolls | the 8 columns the database has | (c) not in the database |
| Optional columns menu, widget | a checkbox per column | a checkbox per column (fixed in W10b; was a tick mark) | — |
| Actions menu (V-01-actions-menu-open) | Exporter, Dupliquer, Supprimer with icons; Saisie des revenus courus … | same entries, our own icons, all stubs | (d) icons; (c) no batch ops |
| Teal amounts | text-info on confirmed orders | text-info on "Bon de commande" rows | — |

- Gate 2 V-01-devis-list (2026-11-18, live clock): chrome 9.6 %, whole 8.9 % (unchanged). Rest: Vendeur column, Numéro width, systray (lines above).

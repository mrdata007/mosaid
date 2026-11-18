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

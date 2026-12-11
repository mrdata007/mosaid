# CRM
> **Test des fonctions â€” 2026-12-11** Â· commit testÃ© `8af909836` (main du 2026-12-11) Â· âœ… 23 Â· âŒ 0 Â· âš ï¸ 0 Â· â€” 2

Menu: **Ventes** (Mes opportunitÃ©s / Mes activitÃ©s / Mes devis / Clients) Â· **Analyse** (PrÃ©visions / OpportunitÃ©s) Â· **Configuration** (Ã‰tapes / Ã‰tiquettes / Motifs de la perte)

Source: `origin/main` web/src/apps/crm/{app,screens,board,opportunities,config,calc-link,logic}.ts(x), i18n/fr/crm.json. Tile "CRM" (teal). Opens with `crm.view` (sees its own cards; `crm.view_all` sees every card). Rights: `crm.manage` writes cards and tags, `crm.configure` writes stages and lost reasons; the database decides and its refusals are shown in plain French. No plan lock.

## How to read this file
- **stub / replica only** = drawn only in the replica build, hidden in live: menu entries **Ã‰quipes** (Ventes group) and **ParamÃ¨tres** (Configuration group); both are empty stubs.
- A "card" = an opportunity. Common list / record behaviour (search facets, Exporter, pager, chatter "Discussion", save bar) is described at the top of ventes.md.

---

## Ventes â€” Mes opportunitÃ©s  (route /a/crm/pipeline) â€” the pipeline
Needs `crm.view`. Views: **Kanban** (default, drag board) and **Liste**.

### Kanban board (columns = the company's stages)
Column header: stage name, number of cards, expected revenue total, coloured activity bar ("ActivitÃ©s : n en retard, n aujourd'hui, n prÃ©vues": red / orange / green). Hint "Glissez une carte vers une autre Ã©tape pour la dÃ©placer." Empty board: "CrÃ©ez votre premiÃ¨re opportunitÃ© â€” Suivez vos prospects du premier contact jusqu'au devis." No stage at all: "Aucune Ã©tape : ajoutez-en une dans Configuration â€º Ã‰tapes."
Card: title (link to the card), "GagnÃ©e" / "Perdue" ribbon, expected amount, company / customer / contact, tag chips, priority stars ("PrioritÃ© : Bonne"â€¦), activity clock, salesperson avatar.
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Drag a card to another column | `crm.manage` (read-only otherwise) | `opportunities.set_stage` (position decided by the server); dropping on a "won" stage marks it won, leaving it reopens; a lost card is refused and returns ("DÃ©placement refusÃ© : la carte reprend sa place.") | card in the new stage | âœ… |
| **+** on a column ("CrÃ©er une opportunitÃ© dans {Ã©tape}") | `crm.manage` | opens the quick-create box: OpportunitÃ© ("par ex. Cuisine sur mesure"), SociÃ©tÃ©, Montant estimÃ© (0,00); **Ajouter** / Annuler â†’ `opportunities.create` (one event id per box, never twice) | new card in that column | âœ… |
| âš™ on a column header ("ParamÃ¨tres de l'Ã©tape {Ã©tape}") | `crm.configure` | opens the stage dialog (see Ã‰tapes) | same | âœ… |
| **+ Ã‰tape** | `crm.configure` | opens the "Nouvelle Ã©tape" dialog | new column | âœ… |
| Card title | always | opens the card form | /a/crm/pipeline/<id> | âœ… |
| Nouveau (control panel) | `crm.manage` | blank card form | /a/crm/pipeline/new | âœ… |

### List view
Columns: OpportunitÃ©, Contact, E-mail, TÃ©lÃ©phone, Ville, Vendeur, Ã‰tape, Montant estimÃ© (sum on groups), ClÃ´ture prÃ©vue, ActivitÃ©s, Statut (hidden). Filters: **Mes opportunitÃ©s** (default on), Sans vendeur, En cours, GagnÃ©e, Perdue, Mes activitÃ©s, ActivitÃ©s en retard, ArchivÃ©e. Group by: Ã‰tape, Vendeur, ClÃ´ture prÃ©vue, Source, Motif de la perte, Client, Statut. Search: OpportunitÃ©, Contact, Client. Default sort: stage position. Empty: "Aucune opportunitÃ© pour le moment â€” Les opportunitÃ©s crÃ©Ã©es dans le tableau par Ã©tapes apparaissent ici." Buttons: Nouveau (`crm.manage`), gear Exporter.

### Record: OpportunitÃ© â€” states: En cours â†’ GagnÃ©e / Perdue (reopenable); also ArchivÃ©e (flag)
Statusbar = the company's stages (default stages: Nouveau, QualifiÃ©, Proposition, GagnÃ©); clicking a stage = `opportunities.set_stage` (needs `crm.manage` and not lost). Ribbon "GagnÃ©e"; red banner "Perdue : {motif}" ; blue banner "Cette opportunitÃ© est archivÃ©e." ; warning banner "Le devis a Ã©tÃ© transformÃ© en commande : marquer l'opportunitÃ© comme gagnÃ©e ?" (a hint only, it never flips the card by itself).
Fields: title OpportunitÃ© (required, "par ex. Cuisine sur mesure"); left: Montant estimÃ© (DH), ProbabilitÃ© (%), Client (type to find; needs `partners.view`; hidden if the person cannot link a customer), Contact, SociÃ©tÃ©, E-mail, TÃ©lÃ©phone, Ville; right: Vendeur, ClÃ´ture prÃ©vue (date), PrioritÃ© (Normale / Bonne / TrÃ¨s bonne / Excellente), Ã‰tiquettes. Refused values (e.g. a wrong e-mail) are said under the field ("Adresse e-mail invalide (ex. nom@societe.ma).", "TÃ©lÃ©phone invalideâ€¦").
Tabs: **Notes internes** (Notes internes text), **Informations complÃ©mentaires** (Source: Visite au magasin / TÃ©lÃ©phone / WhatsApp / Recommandation / Appel d'offres / Autre; CrÃ©Ã© par; Motif de la perte; Note de la perte â€” last two read-only), **Devis** (`sales.view`, when the card has quotes: list of linked quotes newest first with number or "Brouillon", chip "Commande", total TTC; "Aucun devis pour cette opportunitÃ©."), **Calculs** (`calc.use`: each linked calculation with "Version n" and status Brouillon / Devis fait / EnvoyÃ© / GagnÃ© / Perdu / ExpirÃ© / AnnulÃ© / AbandonnÃ©, quote number and price when allowed; "Aucun calcul pour cette opportunitÃ©â€¦").
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Nouveau devis | `crm.manage`, card not lost, customer already linked (or none linkable) â€” primary | dialog "Nouveau devis" ("Ouverture dans Ventesâ€¦"): `opportunities.create_quote` (one event id; refused with "Un devis nÃ©cessite un client : crÃ©ez-le d'abord." if no customer) | opens the new quote in Ventes â€º Devis | âœ… |
| CrÃ©er le client | card not lost, no customer yet, the person may link one â€” replaces Nouveau devis (primary) | dialog "CrÃ©er le client": Nom du client, TÃ©lÃ©phone, Ville, SociÃ©tÃ© (checkbox) â†’ **CrÃ©er et relier**: `customers.create` (goes to the ContrÃ´leur) then links it to the card; stays on the card, no quote made behind your back. Without the right to edit contacts: "Pour crÃ©er un client, il faut le droit de modifier les contacts." | card with its customer | âœ… |
| Calculer | `crm.manage` + `calc.use`, card not lost | opens Calculateur with the card's customer and title ("Ouverture du Calculateur de devisâ€¦"); the server reads them from the card | Calculateur â€º Calculs (model tiles) | âœ… |
| GagnÃ©e | state En cours, `crm.manage` (primary) | `opportunities.mark_won` | state GagnÃ©e (ribbon) | âœ… |
| Perdue | state En cours, `crm.manage` | dialog "Marquer comme perdue": Motif de la perte (active reasons; "Aucun motif actif : ajoutez-en un dans Configuration â€º Motifs de la perte."), Note ("Pourquoi l'avons-nous perdue ?") â†’ **Marquer comme perdue** (`opportunities.mark_lost`); reason required ("Choisissez un motif de la perte.") | state Perdue (banner) | âœ… |
| Rouvrir | state GagnÃ©e or Perdue, `crm.manage` | `opportunities.reopen` | back to En cours | âœ… |
| Devis n (smart button) | card has linked quotes, `sales.view` | opens the newest linked quote | Ventes â€º Devis â€º that quote | âœ… |
| Archiver / DÃ©sarchiver (gear) | `crm.manage` | `opportunities.archive` | card hidden from lists unless "ArchivÃ©e" filter | âœ… |
| Enregistrer / Annuler les modifications | `crm.manage`, editing | `opportunities.create` / `opportunities.update` (only changed keys) | same | âœ… |

---

## Ventes â€” Mes activitÃ©s  (route /a/crm/mes-activites)
Needs `crm.view`. List only: the cards where I have a planned activity (default filter "Mes activitÃ©s"). Columns: OpportunitÃ©, Prochaine activitÃ©, Ã‰chÃ©ance (red when late), ActivitÃ©s, Contact, Vendeur, Ã‰tape, Montant estimÃ©. Row opens the card form. Nouveau (`crm.manage`).

## Ventes â€” Mes devis  (route /a/crm/mes-devis)
Needs `crm.view` + `sales.view`. No screen of its own: opens **Ventes â€º Devis** filtered "Mes devis" (/a/ventes/devis?f=mine).

## Ventes â€” Clients  (route /a/crm/clients)
Needs `crm.view` + `sales.view`. No screen of its own: opens **Ventes â€º Clients** (/a/ventes/clients).

## Ventes â€” Ã‰quipes  (replica only; needs `crm.manage`)
Empty stub, hidden in live.

---

## Analyse â€” PrÃ©visions  (route /a/crm/prevision)
Needs `crm.view`. Views: Kanban (cards by month of expected close, opened grouped by "ClÃ´ture prÃ©vue": month names like "novembre 2026") and Liste. Default filter "En cours". Card: name, amount, "contact Â· Ã©tape", activity clock; click opens the card. List columns: OpportunitÃ©, Contact, Vendeur, Ã‰tape, Montant estimÃ©, ClÃ´ture prÃ©vue. Same filters / group-bys as the pipeline list.

## Analyse â€” OpportunitÃ©s  (route /a/crm/analyse)
Needs `crm.view`. List only, opened grouped by Ã‰tape ("count and expected revenue per group come from the server"). Columns: OpportunitÃ©, Contact, Vendeur, Ã‰tape, Montant estimÃ©, ClÃ´ture prÃ©vue, Statut. No default filter.

---

## Configuration â€” Ã‰tapes  (route /a/crm/etapes)
Needs `crm.configure` to open. Table: Nom de l'Ã©tape, RepliÃ©e (Oui), Ã‰tape gagnÃ©e (Oui). Buttons: **Nouveau** (control panel), name link / row = "Modifier l'Ã©tape" dialog (Nom de l'Ã©tape, RepliÃ©e, Ã‰tape gagnÃ©e â€” "Une opportunitÃ© dÃ©posÃ©e ici est marquÃ©e gagnÃ©e ; si elle en sort, elle repasse en cours."; **Enregistrer** / Annuler â†’ `crm_stages.save`), arrows **â†‘ / â†“** ("Monter {Ã©tape}", "Descendre {Ã©tape}") that re-order (`crm_stages.reorder`, all stages at once). Empty: "Aucune Ã©tape â€” Ajoutez les Ã©tapes de votre suivi commercial."

## Configuration â€” Ã‰tiquettes  (route /a/crm/etiquettes)
Needs `crm.manage`. Table: Nom de l'Ã©tiquette, Couleur (Sans couleur, Rouge, Orange, Jaune, Cyan, Violet, Saumon, Turquoise, Bleu, Framboise, Vert, Lilas). **Nouveau** â†’ dialog "Nouvelle Ã©tiquette" / "Modifier l'Ã©tiquette" (`crm_tags.save`); same name in any case is refused ("Ce nom existe dÃ©jÃ ."). Empty: "Aucune Ã©tiquette â€” Les Ã©tiquettes classent vos opportunitÃ©s."

## Configuration â€” Motifs de la perte  (route /a/crm/motifs)
Needs `crm.configure`. Table: Motif, Actif (Oui / Non), OpportunitÃ©s (how many cards use it). **Nouveau** â†’ dialog "Nouveau motif" / "Modifier le motif" (Nom, Actif; `crm_lost_reasons.save`). Empty: "Aucun motif de la perte â€” Les motifs expliquent pourquoi une opportunitÃ© a Ã©tÃ© perdue."

## Configuration â€” ParamÃ¨tres  (replica only; needs `crm.configure`)
Empty stub, hidden in live.

---

## Flows
`Mes opportunitÃ©s â€º + (colonne) --Ajouter--> Carte (Nouveau) --glisser / clic sur l'Ã©tape--> QualifiÃ© --> Proposition`
`Carte --CrÃ©er le client--> Client (ContrÃ´leur) --Nouveau devis--> Ventes â€º Devis (brouillon) --Confirmer--> Commande (bandeau "marquer l'opportunitÃ© comme gagnÃ©e ?") --GagnÃ©e--> Carte gagnÃ©e`
`Carte --Perdue (motif + note)--> Carte perdue --Rouvrir--> En cours`
`Carte --Calculer--> Calculateur â€º Calculs --Faire le devis--> Ventes â€º Devis` (the tab Calculs lists them)
`Configuration â€º Ã‰tapes --Nouveau / â†‘â†“--> colonnes du tableau` ; `Motifs de la perte --> choix dans "Marquer comme perdue"` ; `Ã‰tiquettes --> chips sur les cartes`
Cross-module jumps: Nouveau devis / Devis n â†’ **Ventes â€º Devis**; Mes devis â†’ Ventes â€º Devis (Mes devis); Clients â†’ **Ventes â€º Clients**; CrÃ©er le client â†’ Ventes customer + **VÃ©rification**; Calculer â†’ **Calculateur**.

---
Counts: 8 live screens (+ the opportunity form) and 2 replica-only stubs; ~45 buttons / links catalogued.


---

## RÃ©sultats des tests â€” Ã©crans et fonctions sans tableau

| Ã‰cran / fonction | Test |
|---|---|
| Ventes â€” Mes activitÃ©s â€” Mes activitÃ©s (list; row opens the card) | âœ… |
| Ventes â€” Mes devis â€” Mes devis (opens Ventes â€º Devis, Mes devis) | âœ… |
| Ventes â€” Clients â€” Clients (opens Ventes â€º Clients) | âœ… |
| Ventes â€” Ã‰quipes â€” Ã‰quipes (replica only) | â€” not in live: replica-only stub |
| Analyse â€” PrÃ©visions â€” PrÃ©visions | âœ… |
| Analyse â€” OpportunitÃ©s â€” OpportunitÃ©s (grouped by Ã‰tape) | âœ… |
| Configuration â€” Ã‰tapes â€” Nouveau / Modifier / â†‘ â†“ | âœ… |
| Configuration â€” Ã‰tiquettes â€” Nouveau / Modifier | âœ… |
| Configuration â€” Motifs de la perte â€” Nouveau / Modifier | âœ… |
| Configuration â€” ParamÃ¨tres (replica only) | â€” not in live: replica-only stub |

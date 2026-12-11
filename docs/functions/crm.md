# CRM
> **Test des fonctions — 2026-12-11** · commit testé `8af909836` (main du 2026-12-11) · ✅ 23 · ❌ 0 · ⚠️ 0 · — 2

Menu: **Ventes** (Mes opportunités / Mes activités / Mes devis / Clients) · **Analyse** (Prévisions / Opportunités) · **Configuration** (Étapes / Étiquettes / Motifs de la perte)

Source: `origin/main` web/src/apps/crm/{app,screens,board,opportunities,config,calc-link,logic}.ts(x), i18n/fr/crm.json. Tile "CRM" (teal). Opens with `crm.view` (sees its own cards; `crm.view_all` sees every card). Rights: `crm.manage` writes cards and tags, `crm.configure` writes stages and lost reasons; the database decides and its refusals are shown in plain French. No plan lock.

## How to read this file
- **stub / replica only** = drawn only in the replica build, hidden in live: menu entries **Équipes** (Ventes group) and **Paramètres** (Configuration group); both are empty stubs.
- A "card" = an opportunity. Common list / record behaviour (search facets, Exporter, pager, chatter "Discussion", save bar) is described at the top of ventes.md.

---

## Ventes — Mes opportunités  (route /a/crm/pipeline) — the pipeline
Needs `crm.view`. Views: **Kanban** (default, drag board) and **Liste**.

### Kanban board (columns = the company's stages)
Column header: stage name, number of cards, expected revenue total, coloured activity bar ("Activités : n en retard, n aujourd'hui, n prévues": red / orange / green). Hint "Glissez une carte vers une autre étape pour la déplacer." Empty board: "Créez votre première opportunité — Suivez vos prospects du premier contact jusqu'au devis." No stage at all: "Aucune étape : ajoutez-en une dans Configuration › Étapes."
Card: title (link to the card), "Gagnée" / "Perdue" ribbon, expected amount, company / customer / contact, tag chips, priority stars ("Priorité : Bonne"…), activity clock, salesperson avatar.
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Drag a card to another column | `crm.manage` (read-only otherwise) | `opportunities.set_stage` (position decided by the server); dropping on a "won" stage marks it won, leaving it reopens; a lost card is refused and returns ("Déplacement refusé : la carte reprend sa place.") | card in the new stage | ✅ |
| **+** on a column ("Créer une opportunité dans {étape}") | `crm.manage` | opens the quick-create box: Opportunité ("par ex. Cuisine sur mesure"), Société, Montant estimé (0,00); **Ajouter** / Annuler → `opportunities.create` (one event id per box, never twice) | new card in that column | ✅ |
| ⚙ on a column header ("Paramètres de l'étape {étape}") | `crm.configure` | opens the stage dialog (see Étapes) | same | ✅ |
| **+ Étape** | `crm.configure` | opens the "Nouvelle étape" dialog | new column | ✅ |
| Card title | always | opens the card form | /a/crm/pipeline/<id> | ✅ |
| Nouveau (control panel) | `crm.manage` | blank card form | /a/crm/pipeline/new | ✅ |

### List view
Columns: Opportunité, Contact, E-mail, Téléphone, Ville, Vendeur, Étape, Montant estimé (sum on groups), Clôture prévue, Activités, Statut (hidden). Filters: **Mes opportunités** (default on), Sans vendeur, En cours, Gagnée, Perdue, Mes activités, Activités en retard, Archivée. Group by: Étape, Vendeur, Clôture prévue, Source, Motif de la perte, Client, Statut. Search: Opportunité, Contact, Client. Default sort: stage position. Empty: "Aucune opportunité pour le moment — Les opportunités créées dans le tableau par étapes apparaissent ici." Buttons: Nouveau (`crm.manage`), gear Exporter.

### Record: Opportunité — states: En cours → Gagnée / Perdue (reopenable); also Archivée (flag)
Statusbar = the company's stages (default stages: Nouveau, Qualifié, Proposition, Gagné); clicking a stage = `opportunities.set_stage` (needs `crm.manage` and not lost). Ribbon "Gagnée"; red banner "Perdue : {motif}" ; blue banner "Cette opportunité est archivée." ; warning banner "Le devis a été transformé en commande : marquer l'opportunité comme gagnée ?" (a hint only, it never flips the card by itself).
Fields: title Opportunité (required, "par ex. Cuisine sur mesure"); left: Montant estimé (DH), Probabilité (%), Client (type to find; needs `partners.view`; hidden if the person cannot link a customer), Contact, Société, E-mail, Téléphone, Ville; right: Vendeur, Clôture prévue (date), Priorité (Normale / Bonne / Très bonne / Excellente), Étiquettes. Refused values (e.g. a wrong e-mail) are said under the field ("Adresse e-mail invalide (ex. nom@societe.ma).", "Téléphone invalide…").
Tabs: **Notes internes** (Notes internes text), **Informations complémentaires** (Source: Visite au magasin / Téléphone / WhatsApp / Recommandation / Appel d'offres / Autre; Créé par; Motif de la perte; Note de la perte — last two read-only), **Devis** (`sales.view`, when the card has quotes: list of linked quotes newest first with number or "Brouillon", chip "Commande", total TTC; "Aucun devis pour cette opportunité."), **Calculs** (`calc.use`: each linked calculation with "Version n" and status Brouillon / Devis fait / Envoyé / Gagné / Perdu / Expiré / Annulé / Abandonné, quote number and price when allowed; "Aucun calcul pour cette opportunité…").
| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Nouveau devis | `crm.manage`, card not lost, customer already linked (or none linkable) — primary | dialog "Nouveau devis" ("Ouverture dans Ventes…"): `opportunities.create_quote` (one event id; refused with "Un devis nécessite un client : créez-le d'abord." if no customer) | opens the new quote in Ventes › Devis | ✅ |
| Créer le client | card not lost, no customer yet, the person may link one — replaces Nouveau devis (primary) | dialog "Créer le client": Nom du client, Téléphone, Ville, Société (checkbox) → **Créer et relier**: `customers.create` (goes to the Contrôleur) then links it to the card; stays on the card, no quote made behind your back. Without the right to edit contacts: "Pour créer un client, il faut le droit de modifier les contacts." | card with its customer | ✅ |
| Calculer | `crm.manage` + `calc.use`, card not lost | opens Calculateur with the card's customer and title ("Ouverture du Calculateur de devis…"); the server reads them from the card | Calculateur › Calculs (model tiles) | ✅ |
| Gagnée | state En cours, `crm.manage` (primary) | `opportunities.mark_won` | state Gagnée (ribbon) | ✅ |
| Perdue | state En cours, `crm.manage` | dialog "Marquer comme perdue": Motif de la perte (active reasons; "Aucun motif actif : ajoutez-en un dans Configuration › Motifs de la perte."), Note ("Pourquoi l'avons-nous perdue ?") → **Marquer comme perdue** (`opportunities.mark_lost`); reason required ("Choisissez un motif de la perte.") | state Perdue (banner) | ✅ |
| Rouvrir | state Gagnée or Perdue, `crm.manage` | `opportunities.reopen` | back to En cours | ✅ |
| Devis n (smart button) | card has linked quotes, `sales.view` | opens the newest linked quote | Ventes › Devis › that quote | ✅ |
| Archiver / Désarchiver (gear) | `crm.manage` | `opportunities.archive` | card hidden from lists unless "Archivée" filter | ✅ |
| Enregistrer / Annuler les modifications | `crm.manage`, editing | `opportunities.create` / `opportunities.update` (only changed keys) | same | ✅ |

---

## Ventes — Mes activités  (route /a/crm/mes-activites)
Needs `crm.view`. List only: the cards where I have a planned activity (default filter "Mes activités"). Columns: Opportunité, Prochaine activité, Échéance (red when late), Activités, Contact, Vendeur, Étape, Montant estimé. Row opens the card form. Nouveau (`crm.manage`).

## Ventes — Mes devis  (route /a/crm/mes-devis)
Needs `crm.view` + `sales.view`. No screen of its own: opens **Ventes › Devis** filtered "Mes devis" (/a/ventes/devis?f=mine).

## Ventes — Clients  (route /a/crm/clients)
Needs `crm.view` + `sales.view`. No screen of its own: opens **Ventes › Clients** (/a/ventes/clients).

## Ventes — Équipes  (replica only; needs `crm.manage`)
Empty stub, hidden in live.

---

## Analyse — Prévisions  (route /a/crm/prevision)
Needs `crm.view`. Views: Kanban (cards by month of expected close, opened grouped by "Clôture prévue": month names like "novembre 2026") and Liste. Default filter "En cours". Card: name, amount, "contact · étape", activity clock; click opens the card. List columns: Opportunité, Contact, Vendeur, Étape, Montant estimé, Clôture prévue. Same filters / group-bys as the pipeline list.

## Analyse — Opportunités  (route /a/crm/analyse)
Needs `crm.view`. List only, opened grouped by Étape ("count and expected revenue per group come from the server"). Columns: Opportunité, Contact, Vendeur, Étape, Montant estimé, Clôture prévue, Statut. No default filter.

---

## Configuration — Étapes  (route /a/crm/etapes)
Needs `crm.configure` to open. Table: Nom de l'étape, Repliée (Oui), Étape gagnée (Oui). Buttons: **Nouveau** (control panel), name link / row = "Modifier l'étape" dialog (Nom de l'étape, Repliée, Étape gagnée — "Une opportunité déposée ici est marquée gagnée ; si elle en sort, elle repasse en cours."; **Enregistrer** / Annuler → `crm_stages.save`), arrows **↑ / ↓** ("Monter {étape}", "Descendre {étape}") that re-order (`crm_stages.reorder`, all stages at once). Empty: "Aucune étape — Ajoutez les étapes de votre suivi commercial."

## Configuration — Étiquettes  (route /a/crm/etiquettes)
Needs `crm.manage`. Table: Nom de l'étiquette, Couleur (Sans couleur, Rouge, Orange, Jaune, Cyan, Violet, Saumon, Turquoise, Bleu, Framboise, Vert, Lilas). **Nouveau** → dialog "Nouvelle étiquette" / "Modifier l'étiquette" (`crm_tags.save`); same name in any case is refused ("Ce nom existe déjà."). Empty: "Aucune étiquette — Les étiquettes classent vos opportunités."

## Configuration — Motifs de la perte  (route /a/crm/motifs)
Needs `crm.configure`. Table: Motif, Actif (Oui / Non), Opportunités (how many cards use it). **Nouveau** → dialog "Nouveau motif" / "Modifier le motif" (Nom, Actif; `crm_lost_reasons.save`). Empty: "Aucun motif de la perte — Les motifs expliquent pourquoi une opportunité a été perdue."

## Configuration — Paramètres  (replica only; needs `crm.configure`)
Empty stub, hidden in live.

---

## Flows
`Mes opportunités › + (colonne) --Ajouter--> Carte (Nouveau) --glisser / clic sur l'étape--> Qualifié --> Proposition`
`Carte --Créer le client--> Client (Contrôleur) --Nouveau devis--> Ventes › Devis (brouillon) --Confirmer--> Commande (bandeau "marquer l'opportunité comme gagnée ?") --Gagnée--> Carte gagnée`
`Carte --Perdue (motif + note)--> Carte perdue --Rouvrir--> En cours`
`Carte --Calculer--> Calculateur › Calculs --Faire le devis--> Ventes › Devis` (the tab Calculs lists them)
`Configuration › Étapes --Nouveau / ↑↓--> colonnes du tableau` ; `Motifs de la perte --> choix dans "Marquer comme perdue"` ; `Étiquettes --> chips sur les cartes`
Cross-module jumps: Nouveau devis / Devis n → **Ventes › Devis**; Mes devis → Ventes › Devis (Mes devis); Clients → **Ventes › Clients**; Créer le client → Ventes customer + **Vérification**; Calculer → **Calculateur**.

---
Counts: 8 live screens (+ the opportunity form) and 2 replica-only stubs; ~45 buttons / links catalogued.


---

## Résultats des tests — écrans et fonctions sans tableau

| Écran / fonction | Test |
|---|---|
| Ventes — Mes activités — Mes activités (list; row opens the card) | ✅ |
| Ventes — Mes devis — Mes devis (opens Ventes › Devis, Mes devis) | ✅ |
| Ventes — Clients — Clients (opens Ventes › Clients) | ✅ |
| Ventes — Équipes — Équipes (replica only) | — not in live: replica-only stub |
| Analyse — Prévisions — Prévisions | ✅ |
| Analyse — Opportunités — Opportunités (grouped by Étape) | ✅ |
| Configuration — Étapes — Nouveau / Modifier / ↑ ↓ | ✅ |
| Configuration — Étiquettes — Nouveau / Modifier | ✅ |
| Configuration — Motifs de la perte — Nouveau / Modifier | ✅ |
| Configuration — Paramètres (replica only) | — not in live: replica-only stub |

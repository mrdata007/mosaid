# Fabrication  (+ Poste de travail, the shop-phone app)

> **Function test 2026-12-11** · commit tested `8af909836` (+ the fixes of this branch) · real API + realistic volume (64 items, 45+45 partners, 7 employees, runs in every state), Playwright desktop 1280x631 FR, phone 390x844, AR.
> Table rows: ✅ 25 · ❌ 0 · ⚠️ 0 · — 3. All checks (table rows + extra checks below): ✅ 79 · ❌ 0 · ⚠️ 1 · — 13.
> Specs: `web/e2e/functions-production/fabrication*.spec.ts`, `poste.spec.ts`. Fixed on this branch: the runs list grouped by Statut showed the raw key « open (5) » (now « En cours (5) »).

Menu: Opérations › (Ordres de fabrication / Ordres de démontage / Rebut / Consommations à valider / Atelier en direct) · Produits › (Produits / Variantes de produit / Nomenclatures / Produits fabriqués) · Analyse › (Analyse de la production) · Configuration › (Paramètres)

Source: `web/src/apps/fabrication/`, `web/src/apps/poste/`, labels `i18n/fr/fabrication.json`, `poste.json`. Who sees the Fabrication tile: `production.manage` or `production.confirm` (the office side). The workers use the separate **Poste de travail** app on a shared shop phone (needs `production.draft` only).

Stubs (Odoo-reference screens with no table or op, shown in the replica build only, "drawn inert", absent from the pilot build): Ordres de démontage, Nomenclatures, Analyse de la production, Paramètres. They are listed below as stubs.

State words of a production run (ordre de fabrication): Brouillon (stub step) → En cours → Terminé; side exit Annulé. A run is born "En cours" (no Brouillon in the database).

## Ordres de fabrication — production runs  (route /a/fabrication/ordres)
List (`runs.list`, every member may read): columns Référence (year/number, e.g. 2026/0007), Début, Produit, Activité suivante (stub), Source (the run's project), Statut des composants (shows "À vérifier"), Quantité, Unité (stub), Anomalie (hidden by default), Fin (hidden by default), Statut (badge). Filters: À faire (default; = En cours), Terminé, Annulé, Anormaux, À vérifier, En retard (stub). Group by: Produit, Statut, Disponibilité des composants (stub). Search: Produit, Référence, Projet. Views: list, kanban (card = product, ref · date, status badge; grouped by status). The reference also draws calendar, pivot, graph, activity buttons (not built).
Buttons on the list: **Nouveau** (`production.manage`) opens the form; selection actions Planifier, Annuler la réservation, Vérifier la disponibilité, Annuler = stubs. Empty state hints to click Nouveau (production.manage).

### Record: Ordre de fabrication — states: En cours → Terminé (or Annulé); status bar shows Brouillon · En cours · Terminé · Annulé  (route /a/fabrication/ordres/<id>, new = /ordres/new)
Fields: Référence de l'OF (title), Produit (active products only; "Aucun produit pour l'instant. Créez-en un d'abord dans Produits"), Quantité (>0), À fabriquer, Quantité produite (when closed), Nomenclature (stub), Projet (open projects only), Entrepôt des matières (store; empty = default warehouse; used by the shop phone for materials and as default for output), Date de début, Fin, Temps passé (minutes as "3 h 05"; "< 1 min"), Main-d'œuvre (HT) (needs `costs.view`; server sends null otherwise), Valeur produite (HT) (needs `costs.view` + `stock_value.view`), Responsable and Date de livraison (stubs). Tabs: **Composants** (read-only lines: Produit, Sens Consommé/Retourné, Proposé, Consommé, Unité, Statut À valider / À vérifier / Validé / Rejeté; saved runs only), **Divers** (stub). Badge "Coût saisi" when a closed run was valued at a typed cost. Banner above the sheet: Anomalie signalée (with reason), Des temps ou des consommations attendent une vérification avant la clôture, Ordre annulé (+ reason, + "Le temps passé reste compté sur le projet : x"), or no/zero cost warning (see runCost below).
Saving a new run = `runs.create` (product, quantity, project, store): the run is "En cours"; toast "Ordre de fabrication créé". A double click is stopped; refusals: product no longer active, project closed or cancelled, quantity must be >0.

| Button / link (FR label) | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Vue d'ensemble (smart button) | saved run | opens the run's overview (minutes per step and per employee, components) | Fabrication › Vue d'ensemble (?run=) | ✅ |
| Projet (smart button) | run has a project the person can read | opens the project | Projet record (/a/projet/projets/<id>) | ✅ |
| Clôturer (primary) | state En cours, `production.manage` | dialog "Clôturer l'ordre de fabrication": **Quantité produite**, **Emplacement des produits finis**, "Article en stock : x"; for a lot-tracked item **Numéro de lot** (required, created if new) and **Date de péremption (facultatif)** (warns if past); if nothing is recorded on the run (no confirmed material line and no minutes) or all figures are 0 DH it asks **Coût total de la production (DH HT)** (optional when zero, required when none: "valoriser au coût saisi"). Buttons **Clôturer** / **Retour**. `runs.close`: the quantity enters stock (on the product's stock item) at the cost of confirmed materials + labour time; times are frozen. Without a stock item on the product: only freezes times. Refused if a step is still running, a time or consumption is to check, or run already closed (run_not_closable) | same record, state Terminé; toast "Ordre de fabrication clôturé" | ✅ |
| Saisir une consommation | state En cours, `production.confirm` | dialog: **Composant**, **Quantité**, **Sens** (Consommé / Retourné), **Employé** ("Ajoutez d'abord cette personne dans Employés" + link **Ouvrir Employés** if the user has no employee card). `usages.add`: the line is validated at once and stock moves; if stock is short it waits in Consommations à valider (toast "Ligne enregistrée : elle attend une vérification…") | Inventaire stock; Employés (link) | ✅ |
| Imprimer les étiquettes | any | stub (drawn inert) | — | — not in live: absent (stub drawn only in the replica build) |
| Signaler une anomalie | state En cours, not abnormal, `production.manage` | dialog with **Motif**; `runs.set_abnormal`: run stays open, flagged in list and sheet | same record | ✅ |
| Lever l'anomalie | abnormal run, `production.manage` | `runs.set_abnormal` off | same | ✅ |
| Annuler l'ordre | state En cours, `production.manage` | dialog **Motif** (required): `runs.cancel`: run goes Annulé, pending consumptions are rejected. Refused if a consumption is already confirmed: "annulez-les d'abord dans la Vue d'ensemble" | state Annulé | ✅ |
| Confirmer (new run, replica only) | new run | stub; our save creates the run | — | — not in live: the new-run form has only « Enregistrer » (checked on the live build) |
| Dupliquer / Supprimer / Fractionner | — | labels exist in the catalogue, not wired (no button) | — | — not in live: no button (the labels exist in the catalogue only) |

## Ordres de démontage — Ordres de déconstruction  (route /a/fabrication/deconstruction)  STUB, replica build only
Empty list drawn with the reference's columns: Référence, Produit, Nomenclature, Ordre de fabrication, Quantité, Unité de mesure, Emplacement d'origine, Statut. Filters Brouillon, Terminé; group by Produit, Ordre de fabrication. No data ever (no unbuild in the database).

## Vue d'ensemble — run overview  (route /a/fabrication/vue-ensemble?run=<id>; no menu entry, opened from the run's smart button)
Breadcrumb Ordres de fabrication › Vue d'ensemble. Read-only figures: Produit, Quantité, Statut (+ "Coût saisi"), Temps passé, Main-d'œuvre (HT) and Valeur produite (HT) (server sends them only with `costs.view` / `stock_value.view`). Tables: **Étapes** (Étape, Temps, Main-d'œuvre per step), **Temps par employé** (Étape, Employé, Temps), **Composants** (Produit, Sens, Consommé, Unité, Statut, Employé, Valeur (HT)).
| Button | When | What it does | Test |
|---|---|---|---|
| Annuler la consommation | per confirmed material line, run still open, `production.confirm` | dialog "Annuler une consommation validée" with required **Motif**: `usages.reverse`, quantities go back to stock, line cancelled, reason kept in history. Toast "Consommation annulée : le stock est remis à jour" | ✅ |

## Rebut — Ordres de mise au rebut  (route /a/fabrication/rebut; `stock.view_movements`)
This is the Inventaire "Rebut" screen reused as is. List: scrap moves (Date, Produit, Depuis/From location, Quantité, Unité, Lot hidden, Motif, Statut Fait). Views list/kanban/pivot/graph per reference. Record form (SCRAP_FORM): move an item (lot-tracked: lot) out of usable stock to the scrap place with a **Motif**; `stock.scrap` effect: the product leaves usable stock, toast "Mis au rebut : le produit est sorti du stock utilisable". See inventaire.md for its full button list.

## Consommations à valider  (route /a/fabrication/consommations; `production.confirm`) — Mosaid only
Table of material lines proposed by the shop floor (from the phone, photo reading or tap count) waiting for the office: Date, Ordre (link → run record), Composant, Sens, Quantité proposée, Unité, Emplacement, Employé, Origine (Photo (lecture automatique) / Comptage sur le téléphone), Statut (À valider / À vérifier with reason: ordre clôturé avant la validation, stock insuffisant, lots périmés, lecture de la photo incertaine, article non reconnu, choisissez le lot). Empty: "Aucune consommation à valider."
| Button | When | What it does | Goes to | Test |
|---|---|---|---|---|
| Valider | each row | dialog "Valider la consommation": check/edit **Quantité (unité)**, pick **Lot** (Automatique = the lot that expires first; or choose; for a return "Le lot sorti pour cet ordre") when the item is lot-tracked; `usages.confirm`: stock is updated. If the stock cannot give it the line goes "À vérifier" with its reason | row leaves list | ✅ |
| Rejeter | each row | dialog "Rejeter la consommation": `usages.reject`, nothing leaves stock | row leaves list | ✅ |
| Ordre (link in row) | each row | opens the run | Ordre de fabrication record | ✅ |

## Atelier en direct  (route /a/fabrication/atelier) — Mosaid only
One card per open run (`runs.open`): product name (link → run record), "ref · quantity", badge **En cours** (someone is on a step) or **En attente**, and the product's steps in order with who is on each ("Personne" if nobody). Button **Actualiser** (control panel) re-reads. Empty: "Aucun ordre de fabrication en cours." The names come from the shop-phone taps of Poste de travail.

## Produits  (route /a/fabrication/produits)
The Ventes product list reused (stock items). Views: kanban (default; photo, name, "stock: qty unit") and list. Columns: ★, Nom, Référence interne (code), Étiquettes (stub), Prix de vente, Coût (needs cost right), En stock, Prévu (stub), Unité. Nouveau (`catalog.edit`); import "items" available. Record = the Inventaire product form (INV_PRODUIT_FORM): tabs Informations générales, Attributs et variantes (stub), Vente, Inventaire (En stock, minimum, suivi par lot), Stock par entrepôt, Comptabilité (stub). Smart buttons: **Disponible** (→ Inventaire › Emplacements filtered on this item), **Prévisions** (stub), **Entrée** / **Sortie** (→ Inventaire › Historique, `stock.view_movements`), stubs Documents, Nomenclature, Stratégies de rangement, Points qualité, Vendu. Buttons Réapprovisionner and Imprimer les étiquettes = stubs; gear menu **Archiver / Désarchiver** (`catalog.edit`), Dupliquer and Supprimer (stub), plus the stock keeper's narrow settings. See ventes.md / inventaire.md for details.

## Variantes de produit  (route /a/fabrication/variantes)
Same product records as a variant list: Référence interne, Variante, Valeurs de la variante (stub), Prix de vente, Coût, En stock, Prévu (stub), Unité. List + kanban, Nouveau (`catalog.edit`), opens the same product form.

## Nomenclatures  (route /a/fabrication/nomenclatures)  STUB, replica build only
Empty list with the reference's columns: Produit, Référence, Type de nomenclature. Filters Fabrication, Kit, Archivé. There is no bill-of-materials table: a run's materials are the lines the shop floor proposes and the office confirms.

## Produits fabriqués — what the workshop makes + its steps  (route /a/fabrication/fiches; `catalog.edit` to write, list readable by every member)
List (`products.list`): Nom, Étapes (number of active steps), Article en stock (✓ when linked); filter Archivé; search by Nom. Button **Nouveau** (`catalog.edit`) opens a dialog.

| Button / link | When visible | What it does | Goes to / creates | Test |
|---|---|---|---|---|
| Nouveau → dialog "Nouveau produit fabriqué" (**Nom du produit**, **Photo**; Créer / Retour) | `catalog.edit` | uploads the picture (kind catalog) then `products.save`. Name and photo are what workers see on the shop phone. Refusals: "Indiquez le nom du produit.", "Choisissez la photo du produit." | lands on the new product's form | ✅ |

### Record: Produit fabriqué (route /a/fabrication/fiches/<id>)
Title = name; photo shown; fields **Article en stock** (the stock item that receives the output of closed runs), **Actif** (untick = archived); tab **Étapes** (rows "Étape" name, editable/removable; a step removed is deactivated by the server, never deleted, its minutes stay; steps keep order; "Pour une nouvelle étape, utilisez « Ajouter une étape » en haut"). Saving = `products.save` + `products.save_steps` (`catalog.edit`).
| Button / link | When visible | What it does | Test |
|---|---|---|---|
| Ajouter une étape | `catalog.edit` | dialog (**Nom de l'étape**, **Photo** JPEG/PNG/WebP ≤5 Mo; Ajouter / Retour): uploads picture then saves; the picture is what the worker sees on the phone; toast "Étape ajoutée" | ✅ |
| En cours (smart button, count) | saved product | opens the runs list filtered on this product, open | ✅ |
| Terminés (smart button, count) | saved product | same, closed runs | ✅ |

## Analyse de la production  (route /a/fabrication/analyse)  STUB, replica build only
No screen definition (no runs aggregate op). The reference offers Graphique and Tableau croisé dynamique; none built.

## Paramètres  (route /a/fabrication/parametres)  STUB, replica build only
No screen definition.

---

# Poste de travail  (separate app tile, blue; route /a/poste/travail; needs `production.draft` only; Mosaid only)
Menu: Mon travail
A single phone-width page for the shared shop phone, big buttons with an icon AND a short word, no price, no cost, no stock quantity. Only shop-safe ops (`shopfloor.board`, `employees.faces`, `steps.record`, `steps.done`, `items.list`, `units.list`, `usages.propose`). Back to "Qui êtes-vous ?" after 60 s untouched (shared phone). Each tap is re-checked against the board first: "Vous êtes déjà sur cette étape." / "Vous n'êtes plus sur cette étape." / "Ce travail n'est plus ouvert."

| Screen / control (FR label) | When visible | What it does | Goes to | Test |
|---|---|---|---|---|
| **Qui êtes-vous ?** — "Sélectionnez votre photo." grid "Ouvriers" of employee faces (empty: "Aucun ouvrier. Le bureau ajoute les ouvriers dans Employés.") | start / after Changer | a tap = me (?w=id) | Mon travail | ✅ |
| **Changer** (swap-person button) | any screen once identified | forget me | Qui êtes-vous ? | ✅ |
| **Mon travail**: block "En cours" (my steps now; "Vous n'êtes sur aucune étape."), block "Prochain travail" (next job; "Rien à commencer pour le moment."), block "Tous les travaux" (every open run as a card: "OF 2026/0007 · Quantité : n", "done/total étapes"; empty "Aucun travail ouvert. Le bureau crée les ordres de fabrication.") | identified | tap a run card = open it | run screen (?run=) | ✅ |
| **Commencer** | step À faire, not mine | `steps.record` start: I am on this step (shows in Atelier en direct) | same | ✅ |
| **Pause** | step I am on | `steps.record` pause | same | ✅ |
| **Terminé** | step I am on | `steps.done`: step marked Terminée | same | ✅ |
| **Reprendre** | step Terminée | `steps.record` start again | same | ✅ |
| Run screen: steps in order, state À faire / En cours (+ who) / Terminée; **Retour** | opened run | — | Mon travail | ✅ |
| **Matière utilisée** | run screen | opens the material screen | Matière | ✅ |
| Matière: search "Chercher une matière", photo grid "Matières" ("Autre matière"), number pad (0-9, Virgule, Effacer), **Utilisé** / **Retourné au stock**, **Envoyer** | material screen | `usages.propose`: a PROPOSED line, stock does not move; toast "Envoyé au bureau pour validation." | Fabrication › Consommations à valider (office) | ✅ |

Refusal texts: "Pas de réseau. Appuyez à nouveau.", "Ce téléphone n'a pas l'autorisation pour cette action.", "Ce travail a été clôturé par le bureau.", "Quantité refusée. Vérifiez le nombre.", "Déjà envoyé avec d'autres valeurs. Rechargez la page."

---

## Flows
- `Produits fabriqués --Nouveau (nom + photo)--> fiche --Article en stock + Ajouter une étape (photo)--> produit prêt pour l'atelier`
- `Ordres de fabrication --Nouveau (produit, quantité, projet, entrepôt)--> OF En cours --(atelier: Poste de travail Commencer / Pause / Terminé)--> Atelier en direct (qui est sur quelle étape) + temps par étape`
- `Poste de travail --Matière utilisée / Envoyer--> ligne proposée --> Consommations à valider --Valider--> stock sort (ou À vérifier si stock insuffisant) --> Composants de l'OF`
- `OF --Saisir une consommation (production.confirm)--> ligne validée tout de suite (stock à jour)`
- `OF --Vue d'ensemble--> temps/employés/composants --Annuler la consommation--> stock remis`
- `OF --Signaler une anomalie--> OF marqué Anormal (filtre Anormaux) --Lever l'anomalie--> normal`
- `OF --Clôturer (quantité, emplacement, lot/péremption, coût si vide)--> Terminé: produit fini entre en stock au coût matières + main-d'œuvre; temps figés`
- `OF --Annuler l'ordre (motif)--> Annulé (consommations en attente rejetées)`
- `Calcul gagné (Calculateur) --Préparer les fabrications--> OF liés au projet`; `Projet --Fabrication (smart button)--> Ordres de fabrication filtrés sur le projet`; `OF --Projet--> Projet`
- `Produit (Inventaire) --Disponible / Entrée / Sortie--> Emplacements / Historique`
- `Rebut --> produit sort du stock utilisable (Inventaire)`


## Test results — every check run (table rows and the extra checks)

| Check | Result | Note |
|---|---|---|
| Check AR desktop: ordres | ✅ |  |
| Check AR desktop: record | ✅ |  |
| Check AR desktop: consommations | ✅ |  |
| Check AR desktop: atelier | ✅ |  |
| Check AR desktop: fiches | ✅ |  |
| Check AR desktop: overview | ✅ |  |
| Check AR phone: ordres | ✅ |  |
| Check AR phone: record | ✅ |  |
| Check AR phone: consommations | ✅ |  |
| Check AR phone: atelier | ✅ |  |
| Check AR phone: fiches | ✅ |  |
| Check AR phone: overview | ✅ |  |
| Check FR phone: ordres | ✅ |  |
| Check FR phone: record | ✅ |  |
| Check FR phone: consommations | ✅ |  |
| Check FR phone: atelier | ✅ |  |
| Check FR phone: fiches | ✅ |  |
| Check FR phone: overview | ✅ |  |
| Check Poste AR phone: who | ✅ |  |
| Check Poste AR phone: my work | ✅ |  |
| Clôturer (primary): outputs enter stock at materials + labour | ✅ |  |
| Clôturer: Quantité produite empty / 0 refused | ✅ |  |
| Clôturer: lot-tracked item asks Numéro de lot + Date de péremption | ✅ |  |
| Clôturer: no recorded cost asks « Coût total de la production » (valoriser au coût saisi) | ✅ |  |
| Clôturer: refused while a consumption waits for checking | ✅ |  |
| Consommations à valider: table | ✅ |  |
| Ordre (link in row) | ✅ |  |
| Valider: quantity edited, stock moves | ✅ |  |
| Valider: insufficient stock → À vérifier with its reason | ✅ |  |
| Rejeter | ✅ |  |
| Valider: lot picker for a lot-tracked item (Automatique = first expiry) | ✅ |  |
| Atelier en direct: one card per open run, Actualiser | ✅ |  |
| Produits fabriqués: list (Nom, Étapes, Article en stock), filter Archivé, search | ✅ |  |
| Nouveau → dialog « Nouveau produit fabriqué » | ✅ |  |
| Nouveau: Retour (cancel) | ✅ |  |
| Record: Article en stock + Actif | ✅ |  |
| Ajouter une étape (dialog, photo) | ✅ |  |
| Record: step rename / remove (deactivated, never deleted) | ✅ |  |
| En cours / Terminés (smart buttons, counts) | ✅ |  |
| Produits: list + kanban + Nouveau + record smart buttons | ✅ |  |
| Produits: Entrée / Sortie smart buttons → Inventaire › Historique | ✅ |  |
| Produits: gear Archiver / Désarchiver | ✅ |  |
| Produits: Réapprovisionner (stub) | — | — not in live: absent from the live build |
| Produits: Prévisions (stub) | — | — not in live: absent from the live build |
| Produits: Documents (stub) | — | — not in live: absent from the live build |
| Produits: Nomenclature (stub) | — | — not in live: absent from the live build |
| Produits: Dupliquer (stub) | — | — not in live: absent from the live build |
| Produits: Imprimer les étiquettes (stub) | — | — not in live: absent from the live build |
| Variantes de produit: list + Nouveau | ✅ |  |
| Rebut: list + record form (stock.scrap) | ✅ |  |
| Ordres de démontage | — | — not in live: no menu entry and no screen in the live build (replica-only stub) |
| Nomenclatures | — | — not in live: no menu entry and no screen in the live build (replica-only stub) |
| Analyse de la production | — | — not in live: no menu entry and no screen in the live build (replica-only stub) |
| Paramètres | — | — not in live: no menu entry and no screen in the live build (replica-only stub) |
| Roles: ventes has no Fabrication tile, runs still readable (runs.list) | ⚠️ | runs.list answers 403 for ventes: the map says every member may read the runs (map stale or right missing) |
| Roles: production sees Fabrication with Nouveau; runs open | ✅ |  |
| Roles: production sees no cost (Main-d'œuvre / Valeur produite hidden) | ✅ |  |
| Ordres de fabrication: list columns, default filter À faire | ✅ |  |
| Filters: Terminé / Annulé / Anormaux / À vérifier | ✅ |  |
| Group by: Produit / Statut | ✅ |  |
| Search: Produit, Référence, Projet | ✅ |  |
| Views: list, kanban | ✅ |  |
| Buttons on the list: selection actions Planifier, Annuler la réservation, Vérifier la disponibilité, Annuler | — | — not in live: the four selection actions are absent from the live build (stubs of the replica build) |
| Nouveau (new run): product, quantity, project, store | ✅ |  |
| Nouveau: project closed refuses a run | ✅ |  |
| Vue d'ensemble (smart button) | ✅ |  |
| Projet (smart button) | ✅ |  |
| Imprimer les étiquettes | — | — not in live: absent (stub drawn only in the replica build) |
| Dupliquer / Supprimer / Fractionner | ✅ |  |
| Saisir une consommation | ✅ |  |
| Saisir une consommation: stock short → waits in Consommations à valider | ✅ |  |
| Signaler une anomalie | ✅ |  |
| Lever l'anomalie | ✅ |  |
| Annuler la consommation (Vue d'ensemble) | ✅ |  |
| Annuler l'ordre (motif required; pending lines rejected) | ✅ |  |
| Poste de travail: app tile (production.draft only) | ✅ |  |
| Qui êtes-vous ? — faces grid | ✅ |  |
| Changer (swap-person button) | ✅ |  |
| Mon travail: blocks En cours / Prochain travail / Tous les travaux | ✅ |  |
| tap a run card = open it → run screen | ✅ |  |
| Commencer | ✅ |  |
| Pause | ✅ |  |
| Terminé | ✅ |  |
| Reprendre | ✅ |  |
| Tap re-checked: « Vous êtes déjà sur cette étape » / « n'êtes plus » | ✅ |  |
| Matière utilisée: search, grid, number pad, Utilisé / Retourné, Envoyer | ✅ |  |
| Matière: Retourné au stock + Autre matière | ✅ |  |
| Refusal: Pas de réseau. Appuyez à nouveau. | ✅ |  |
| Refusal: Ce travail a été clôturé par le bureau. | ✅ |  |
| Back to « Qui êtes-vous ? » after 60 s untouched (shared phone) | ✅ |  |
| Wrong run id: « Ce travail n'est plus ouvert. » | ✅ |  |
| Confirmer (new run, replica only) | — | — not in live: the new-run form has only « Enregistrer » (checked on the live build) |
| En cours (smart button, count) | ✅ |  |

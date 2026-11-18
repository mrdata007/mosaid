# Employés + RH apps (Congés, Présences, Notes de frais, Paie) — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/employes/` (git-ignored — they show employee names, photos, phones, e-mails, amounts). Shared chrome
is in `00-global.md`. **No personal data here** (no employee / user names, wages, amounts, phones, e-mails,
addresses, IDs). ID prefix: **E-**. Models: `hr.employee`, `hr.department`, `hr.leave*`, `hr.attendance`,
`hr.expense`, `hr.expense.sheet`, `hr.payslip*`, `hr.contract`.
Shorthand: `x,y WxH | size/weight/line-height | colour | bg | p | m | b | r`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README "Views that write by themselves". One "Nouveau" (employee)
opened untouched and left with **↺**. All other views opened by menu or by `view_type=list` URL.
**Never clicked:** the systray **Présences** check-in button, *Mode kiosque*, *Prestations* (work-entry Gantt),
Plan de lancement, Demande de signature, Indexer les contrats, Charger / Scanner (file picker), Créer le rapport,
Soumettre au manager, Voir le rapport, Joindre le reçu, Nouvelle demande d'allocation, Attribuer un badge, Générer
(badge ID), any gear / Actions item, any Gantt / calendar cell, any search-panel checkbox, the payroll dashboard note
editor and Annuel/Mensuel switches, kanban card colour swatches, hierarchy nodes (draggable), the department card
menu items.

## Incidents: none

One mis-aimed click (a Configuration menu item was not open yet, so the click landed on the first row of *Lieux de
travail* and opened that record's form, 01:4x UTC). Nothing was typed; the form showed no unsaved mark; a count
right after gave `hr.work.location` written today = 0. Left by navigation. After that, config lists were opened only
by URL.

**Counts** (`search_count`; all incl. archived · active · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| hr.employee | 2 · 2 · 0 · 0 | 2 · 2 · 0 · 0 |
| res.users | 7 · 3 · 0 · 0 | 7 · 3 · 0 · 0 |
| hr.payslip | 0 · 0 · 0 | 0 · 0 · 0 |
| hr.leave | 0 · 0 · 0 · 0 | 0 · 0 · 0 · 0 |
| hr.leave.allocation | 0 · 0 · 0 · 0 | 0 · 0 · 0 · 0 |
| hr.attendance | 2 · 0 · 0 | 2 · 0 · 0 |
| hr.expense | 5 · 0 · 0 | 5 · 0 · 0 |
| hr.expense.sheet | 4 · 0 · 0 | 4 · 0 · 0 |
| hr.contract | 0 | 0 |
| hr.department | 2 · 2 · 0 · 0 | 2 · 2 · 0 · 0 |
| res.groups | 125 · 0 · 0 | 125 · 0 · 0 |
| res.company | 1 · 1 · 0 · 0 | 1 · 1 · 0 · 0 |
| hr.payroll.note / hr.work.entry | 1 / 0 | 1 / 0 (checked around the payroll dashboard) |

Also after: hr.work.location, hr.leave.type, res.config.settings: 0 created / written today. `ir.attachment`
created today = 1: the `mail.compose.message` temporary PDF from 00:05 UTC (earlier pro-forma look, §1.3b point 2 —
**still present**, not from this run). `res.partner` written today = 16: the Contacts map incident (contacts.md), not
from this run.

**Empty apps / screens:** Congés (no leave, no allocation, no accrual plan, no public holiday, no mandatory day),
Contrats (0), Paie (0 payslips, 0 batches, 0 salary attachments, 0 work entries), Présences analysis (only 2 old
attendances, outside the default 3-month filter). Notes de frais has data (5 expenses, 4 reports).

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| E-00 | Employés top menus | navbar | documented | E-00-menu-configuration |
| E-01 | Employees kanban (default) + search panel + search dropdown | Employés › Employés | documented (+metrics) | E-01-* |
| E-02 | Employees list, optional cols, gear | view switcher | documented | E-02-employees-list |
| E-03 | Activity / Graph / Pivot | view switcher | documented | E-03-* |
| E-04 | Hiérarchie (org chart view) | view switcher / Employés › Organigramme | documented | E-04-hierarchy |
| E-05 | Contrats (empty, sample groups) | Employés › Tous les contrats | documented | E-05-contrats-empty |
| E-10 | Employee form: 4 tabs, smart buttons, header buttons, gear, chatter | row | documented (+metrics) | E-10-* |
| E-11 | New employee form — discarded ↺ | Nouveau | documented | E-11-new-employee-form |
| E-20 | Départements kanban (+ card ⋮ menu) and list | Départements | documented | E-20-* |
| E-21 | Département form | card / row | documented | E-21-departement-form |
| E-30…E-36 | Config lists: Lieux de travail (+form), Raisons du départ, Postes (empty), Types d'emploi, Horaires, Plans, Badges | Configuration | documented | E-30…E-36 |
| E-40 | Congés: menus, Tableau de bord (year calendar) | Congés › Mes congés › Tableau de bord | documented (+metrics) | E-40-* |
| E-41 | Vue d'ensemble (Gantt, empty) | Congés › Vue d'ensemble | documented | E-41-* |
| E-42…E-44 | Approbations › Congés / Allocations, Mes congés (all empty) | Congés | documented | E-42…E-44 |
| E-45 | Types de congés list + form | Configuration › Type de congés | documented (+metrics) | E-45-* |
| E-46…E-48 | Plans de cumul, Congés publics, Jours de pression (empty) | Configuration | documented | E-46…E-48 |
| E-50…E-52 | Présences list (grouped), Gantt, Analyse (empty) | Présences app | documented | E-50…E-52 |
| E-60 | Mes notes de frais list + summary band + search | Notes de frais | documented (+metrics) | E-60-* |
| E-61 | Expense form, state Fait | row | documented (+metrics) | E-61-* |
| E-62 | Rapports list with search panel | Rapports de note de frais | documented (+metrics) | E-62-* |
| E-63 | Report form: À soumettre, Fait + PAYÉ ribbon | row | documented (+metrics) | E-63-* |
| E-64 | Catégories de notes de frais | Configuration | documented | E-64-* |
| E-70 | Paie menus + Tableau de bord | Paie | documented (+metrics) | E-70-* |
| E-71…E-74 | Fiches de paie, Lots, Structures, Saisies sur salaire | Paie | documented | E-71…E-74 |
| E-90…E-93 | Settings blocks Employés / Paie / Présences / Notes de frais | Paramètres sidebar | documented (labels) | E-90…E-93 |
| — | Paie › **Prestations** (work-entry Gantt) | — | **not opened** (precaution, not tested): in Odoo the work-entry view generates work entries for the period it shows when it loads — likely a view that writes by itself | — |
| — | Présences › **Mode kiosque** | — | **not opened**: kiosk page lets anyone check in/out | — |
| — | Recrutement, Feuilles de temps, Planning apps; Défis / Historique des objectifs | — | not in this brief | — |
| — | New forms other than the employee (department, leave, allocation, expense, report, payslip, contract) | Nouveau | not opened: the brief allows a look-only Nouveau; one representative (employee) done; leave/expense new forms compute defaults that look like a draft request | — |
| — | Phone width | — | not captured (README screen limit) | — |

---

## E-00 Employés menus — `E-00-menu-configuration.jpg`

Navbar: **Employés** · **Employés ▾** (Employés · Organigramme · Tous les contrats) · **Départements** (direct) ·
**Analyse ▾** (Contrats) · **Configuration ▾**: Paramètres · `#`Employé: Départements · Lieux de travail · Raisons
du départ · `#`Recrutement: Postes de travail · Types d'emploi · `#`Contrats: Horaires de travail · `#`Planning
d'activités: Plans d'intégration/de gestion des départs · `#`Défis: Badges · Défis · Historique des objectifs.

## E-01 Employees kanban — `E-01-employees-kanban.jpg` (+metrics), `E-01-search-dropdown.jpg`

- Views: **Kanban** (default) · List · Activity · Graphique · Tableau croisé dynamique · **Hiérarchie**. No map view.
  No default facet; pager `1-2 / 2`.
- **Search panel** left 0,103 220×528, white, right border `#d8dadd`, p 0 4 48 16: header "👥 DÉPARTEMENT" (icon +
  caps 14/400 bold-looking via `<b>`), values "Tous" (active: bg `#e6f2f3`, 14/500 `#111827`) and one row per
  department with a counter right (13/500, `#374151` at 76 %).
- **Card** 332×96 (3 per row at 1280 minus panel): photo fill-left 95×95; name 15.4/500 `#111827`; job title 14/400;
  work e-mail line 13/400 with a small presence circle; top-right presence icon (green ring = present/online, amber
  dot = absent), bottom-right user letter tile (red "A") + activity clock `#017e84`.
- **Search dropdown** — Filtres: Sur les congés · Au travai (sic, label cut in Odoo) | Mon équipe · Mon département |
  Nouvelles recrues | Horaire fixe · Horaire flexible | Archivé | Ajouter un filtre personnalisé. Regrouper par:
  Manager · Département · Poste · Date de début ▸ · Étiquettes | Ajouter un groupe personnalisé ▾. Favoris: Enregistrer
  la recherche actuelle ▸.

## E-02 Employees list — `E-02-employees-list.jpg`

Search panel stays on the left. Columns: ☐ 42 · **Nom de l'employé** 136 · Téléphone professionnel · Adresse email
professionnelle · Première date de contrat · Activités 64 (clock) · Date limite de l'activité à venir · Département 107
· Poste 56 · Manager 79 · toggle (headers truncated with "…" at 1280). Optional columns: ☑ Téléphone professionnel ·
☑ Première date de contrat · ☑ Activités · ☐ Activité par · ☑ Date limite de l'activité à venir · ☑ Manager · ☐ Lieu de
travail · ☐ Présences · ☐ Approbateur de feuilles de temps · ☐ Approbateur des notes de frais · ☐ Approbateur de congés
· ☐ Étiquettes · ☐ Nationalité (pays) · + Ajouter un champ personnalisé. Gear: Importer des enregistrements · Tout
exporter · Connaissances · Feuille de calcul.

## E-03 Activity / Graph / Pivot — `E-03-activity.jpg`, `E-03-graph.jpg`, `E-03-pivot.jpg`

Activity: columns Email · Appeler · Réunion · À faire · Rappel · Télécharger un document · Demander une signature ·
Approuver; "+ Planifier une activité" (no Nouveau in the control panel). Graph: default line chart grouped by
*Première date de contrat* (empty axes −1…1). Pivot: rows Total › Aucun, measure **Nombre**. Anatomy = G-20…G-22.

## E-04 Hiérarchie — `E-04-hierarchy.jpg`

Org chart view (no pager, no search panel). Each node: card 234×106 (b all `#d8dadd`, m-top 24), round photo 48 on the
top edge, grey header band 30 high, name centred 14/500, presence dot right; nodes laid out in a row
(`o_hierarchy_row`, p-bottom 24). With no managers set, every employee is a root. Nodes are draggable (re-parenting
writes) — not touched.

## E-05 Contrats — `E-05-contrats-empty.jpg`

Action *Contrats* (hr.contract), facet **Statut** (group-by, teal), buttons **Nouveau** + secondary **Indexer les
contrats**; views List · Kanban · Activity. Empty state over blurred sample groups (Annulé · Expiré · Nouveau · En
cours): illustration + "Créer un nouveau contrat". Columns: Employé · Référence du contrat · Département · Poste · Date
de début (sorted ▾) · Date de fin · Type de contrat · Horaire de travail · Statut.

## E-10 Employee form — `E-10-employee-form-top.jpg` (+metrics), `-tab-pro.jpg`, `-tab-privees.jpg`, `-tab-rh.jpg`

- **Control panel:** Nouveau · breadcrumb "Employés / <name>" + gear · smart buttons **Documents N** · **Contrats N**
  (label + count in red `#d23f3a` when 0 contracts) · **Congé** · **Feuilles de temps** · Knowledge · pager.
- **Header row:** secondary buttons **Plan de lancement** · **Demande de signature** (no statusbar).
- **Sheet top:** small teal chat bubble icon before the name; name h1 33.6/500 (edit placeholder "Nom de l'employé",
  41.6/400 with teal underline when empty); job title h2 21/500 (placeholder "Poste de travail"); tags line
  (placeholder "Étiquettes"); photo 90×90 right with presence dot 16×16 on its top-right corner.
- Left: Téléphone portable professionnel · Téléphone professionnel · Adresse email professionnelle (labels wrap on 2
  lines, 150 wide). Right: Département · Poste · Manager · Mentor ?.
- **Tabs:** Informations professionnelles · Badges attribués · Informations privées · Paramètres RH.
  - *Informations professionnelles*: `#`LIEU Adresse professionnelle (multi-line address) · Lieu de travail;
    `#`VALIDATEURS Note de frais ? · Congés ? · Feuille de temps ? · Présences ?; `#`PLANIFIER Heures de travail ·
    Fuseau horaire ?; `#`PLANNING Rôles ? · Rôle par défaut ?; right column `#`ORGANIGRAMME with an info alert (bg
    `#d1ecf1`, text `#0e616e`, p 8 16): **Aucune position hiérarchique.** / "Cet employé n'a pas de responsable ni de
    subordonné." / "Afin d'obtenir un organigramme, ajoutez un responsable et enregistrez."
  - *Badges attribués* (empty): link-button **Attribuer un badge** + "Accordez son premier badge à cet employé" + muted
    "Les badges sont une reconnaissance du bon travail. Donnez-les aux personnes que les méritent selon vous."
  - *Informations privées*: `#`CONTACT PRIVÉ Adresse personnelle (Rue… · Rue 2… · Ville · Statut · Code postal ·
    Pays) · Email · Téléphone · Numéro de compte bancaire ? · Langue · Distance Domicile-Lieu de Travail · Plaque de la
    voiture privée ?; `#`SITUATION FAMILIALE État civil · Nombre d'enfants à charge; `#`URGENCE Nom du contact ·
    Téléphone du contact; `#`ÉDUCATION Niveau du certificat · Champ d'étude · Établissement scolaire; `#`PERMIS DE
    TRAVAIL N° de visa · N° de permis de travail · Date d'expiration du visa · Date d'expiration du permis de travail ·
    Permis de travail; `#`CITOYENNETÉ Nationalité (pays) · N° d'identification · Numéro de sécurité sociale ? · N° de
    passeport · Genre · Date de naissance · Lieu de naissance · Pays de naissance · Non-résident ?.
  - *Paramètres RH*: `#`STATUT Type d'employé ? · Utilisateur lié ? (letter tile + name); `#`PRÉSENCE/POINT DE VENTE
    Code PIN ? · ID du badge ? + teal link **Générer** at the right; `#`PAIE Numéro d'enregistrement de l'employé;
    `#`PARAMÈTRES DE L'APPLICATION Objectif de temps de facturation (00:00) · Coût horaire.
- **Gear:** Imprimer | Archiver · Dupliquer · Ajouter des propriétés · Créer un utilisateur · Envoyer le lien d'accès
  aux documents RH · Supprimer.
- **Chatter** under the sheet: Envoyer un message · Note · WhatsApp · Activités | 🔍 📎 followers Suivre;
  "Vous consultez des messages plus anciens / Sauter au présent" bar; tracking lines (field (Nom de l'employé)).

## E-11 New employee — `E-11-new-employee-form.jpg`

Breadcrumb "Employés / Nouveau" + gear + ☁ / ↺ (unsaved mark from the start). Smart buttons only **Documents 0** and
**Contrats 0** (red). Header buttons still shown. Tabs: Informations professionnelles · Informations privées ·
Paramètres RH (no *Badges attribués*); the last-used tab stays selected. Type d'employé defaults to "Employé".
Discarded with ↺; back to the previous view; count unchanged.

## E-20 / E-21 Départements — `E-20-departements-kanban.jpg`, `-card-menu.jpg`, `-list.jpg`, `E-21-departement-form.jpg`

- Views Kanban (default) · List · Hiérarchie; pager `1-2 / 2`.
- **Card** 616×137 (2 per row): name as teal link 14/400 top-left · ⋮ menu top-right · primary button **"N Employés"**
  (bg `#714b67`, 91×32). Card ⋮ menu: header **Rapports** · Congés · Notes de frais · Recrutements · Présences ·
  Feuilles de temps · Configuration, then a 4×3 grid of colour swatches (first = no colour, red slash). Not clicked.
- **List:** Nom du département 372 · Manager 183 · Employés 173 (right-aligned) · Département parent 352 · Code 126
  (shows the colour swatch: white with red diagonal = no colour) · toggle.
- **Form:** smart buttons **Employés N** · **Plans N**; fields Nom du département (+ teal **FR** translate badge) ·
  Manager · Département parent · Code (= colour swatch). Chatter below (first line "Department created" by OdooBot).

## E-30 … E-36 Configuration lists

All: Nouveau · title + gear · search · pager; list only unless stated. Not clicked into except E-30 (see Incidents).
| ID | Title | Columns (width at 1280) | Records | Notes |
|---|---|---|---|---|
| E-30 | Lieux de travail | Lieu de travail 504 · Image de couverture 702 | 3 | cover = inline radio + 3 icons (home / building / pin), selected radio teal. Form: Lieu de travail · Adresse professionnelle (m2o + → ) · Image de couverture radios; no chatter |
| E-31 | Raisons du départ | ⠿ · Motif 1173 | 3 | handle column |
| E-32 | Postes de travail | ⠿ · Poste · Département · Candidatures · Cible | 0 | search panel "Tous"; empty state over sample rows "Prêt à recruter plus efficacement ?" / "Créons une offre d'emploi." |
| E-33 | Types d'emploi | ⠿ · Nom 762 · Pays 412 | 5 | |
| E-34 | Temps de travail (Horaires) | Temps de travail 533 · Taux de temps de travail 339 · # Contrats qui l'utilisent 334 | 3 | reached by URL it opened under the **Paie** app navbar |
| E-35 | Plans d'intégration/de gestion des départs | Nom 331 · Nombre d'étapes 464 · Département 411 | 2 | title truncated "…" in the breadcrumb |
| E-36 | Badges | Badge · Total · Total mensuel · Mon total · Autorisation d'attribution | 3 | views Kanban · List |

## E-40 Congés — `E-40-conges-menu-configuration.jpg`, `E-40-conges-dashboard.jpg` (+metrics)

- Navbar: **Congés** · **Mes congés ▾** (Tableau de bord · Mes congés · Mes allocations) · **Vue d'ensemble** (direct)
  · **Approbations ▾** (Congés · Allocations) · **Analyse ▾** (par employé · par type) · **Configuration ▾** (Type de
  congés · Plans de cumul de congés · Congés publics · Jours de pression).
- **Tableau de bord** (hr.leave, calendar, year scale): control panel Nouveau · "Tableau de bord" + gear · facet
  **Actif**; views Calendar · List · Activity. Toolbar row (h 49, p 8 16, bottom border): ← → · **Année ▾** · Aujourd'hui
  · "2026" 15.4/500; right: sidebar toggle icon. Under it a grey band (bg `#f9fafb`, h 32) holding the allocation
  cards — here empty except the secondary button **Nouvelle demande d'allocation** centred (219×32). Body: 12 mini
  months in 2 columns (each 336 wide, title "janvier 2026" 14/400; headers L M M J V S D 12/500; week numbers 12/500 in
  a 20-wide first column; day cells 46×32, weekend cells bg `#e7e9ed` at 50 %). Right sidebar 210 wide white:
  **Légende** (15.4/500) · ■ Validé · ▨ À approuver · — Refusée.

## E-41 Vue d'ensemble — `E-41-conges-vue-ensemble-gantt-empty.jpg`

Gantt (hr.leave.report.calendar), title "Tous les congés", facet **Mon équipe**, views Gantt · Calendar. Toolbar
Aujourd'hui · ← **Mois ▾** → · "novembre 2026"; header row "Congés" + days 01…30, today column outlined amber
(`#dca665`, bg `#fffaeb`). Empty: "Aucune donnée à afficher" / "Essayez d'ajouter des enregistrements ou assurez-vous
qu'il n'existe aucun filtre actif dans la barre de recherche." over blurred sample rows.

## E-42 … E-44 Approbations and Mes congés (empty)

| ID | Screen | Facets | Views | Columns | Empty-state text |
|---|---|---|---|---|---|
| E-42 | Approbations › Congés ("Tous les congés") | En attente de ma signature | List · Kanban · Calendar · Activity · Gantt | Employés · Type de congés · Description · Date de début · Date de fin · Durée · Statut + (action buttons col) | "Découvrez le tableau de bord des congés." / "La meilleure façon de suivre vos congés payés, jours de maladies et autres demandes d'approbation." (search panel "Tous" left) |
| E-43 | Approbations › Allocations | Mon équipe · Employé actif | List · Kanban · Activity | Employé · Type de congés · Description · Montant · Type d'allocation · Statut | "Créer un nouvelle allocation de congé" / two lines about managers and employees |
| E-44 | Mes congés | — | List · Kanban · Activity | Type de congés · Description · Date de début · Date de fin · Durée · Statut | "Suivez toutes vos demandes de congés." / "La meilleure façon de suivre vos demandes de congés, jours de maladie et autres demande d'approbations." |

Sample rows behind the empty state show the status pills and inline **✓ Valider / ✕ Refuser** buttons (blurred).

## E-45 Types de congés — `E-45-types-conges-list.jpg`, `E-45-type-conges-form-top.jpg` (+metrics), `-bottom.jpg`

List: ⠿ · Nom d'affichage 312 · Approbation 563 · Type de prestation 298; 4 records; views List · Kanban.
Form (no statusbar, no chatter): smart buttons **Allocations N** · **Congés N,NN**; name h1 + **FR** badge.
`#`DEMANDES DE CONGÉS Approbation (radio list: Pas de validation · Par gestionnaire des congés · Par responsable de
l'employé · Par responsable de l'employé et le gestionnaire des congés) | `#`DEMANDES D'ALLOCATION Nécessite une
allocation ? (◉ Oui ○ Sans limites, inline) · Demandes de l'employé ? (Demandes de jours supplémentaires autorisées /
Pas autorisé) · Approbation ? (Approuvées par le gestionnaire des congés / Aucune validation nécessaire);
`#`CONFIGURATION Gestionnaire des congés notifié ? (tag pill 13/400 bg `#e6dddd` with ×) · Prendre congé · Autorisation
de joindre des justificatifs ☐ · Type de congé ? | `#`LIMITE NÉGATIVE Autoriser une limite négative ? ☐; `#`PAIE Type
de prestation; `#`OPTIONS D'AFFICHAGE Couleur ? (swatch) · Image de couverture (grid of ~31 radio + purple icon
pairs). Radio 14×14, checked = teal fill `#017e84`.

## E-46 … E-48 (empty lists, no empty-state illustration, plain blank rows)

E-46 Plans de cumul de congés: Nom 1059 · Niveaux · Employés. E-47 Congés publics (facet **Période: 2026**): Nom ·
Date de début · Date de fin · Heures de travail · Type de prestation. E-48 Jours de pression (facet Période: 2026): Nom
· Date de début · Date de fin · Couleur.

## E-50 … E-52 Présences

- Navbar: **Présences** · **Présences** · **Mode kiosque** · **Analyse** · **Configuration** — all direct links
  (Configuration = the settings page, E-92). Systray check-in button (red dot) is shown in every app; **not clicked**.
- **E-50 list** (`E-50-presences-list-grouped.jpg`, `-expanded.jpg`): facet **Employé** (group-by); views Gantt ·
  List; group row (h 32, name 14/500 `#111827`, count in brackets, sums right "00:00"); columns Employé (avatar + name)
  · Arrivée · Départ (dd/mm/yyyy hh:mm:ss) · Heures de travail · Heures supplémentaires.
- **E-51 Gantt** (`E-51-presences-gantt.jpg`): toolbar Aujourd'hui · ← **Jour ▾** → · "mercredi 18 novembre 2026";
  header "Jours" + hours 0…23; current hour column amber; no rows for today.
- **E-52 Analyse**: facets **Les 3 derniers mois** + group-by **Arrivée: Semaine > Employé**; Graphique · Tableau
  croisé dynamique; empty: "Pas d'enregistrements de présence trouvés" / "Le rapport des présentes de vos employés
  sera affiché ici." over a blurred sample line chart.

## E-60 … E-64 Notes de frais

- Navbar: **Notes de frais** · **Mes notes de frais ▾** (Mes notes de frais · Mes rapports) · **Rapports de note de
  frais** (direct) · **Analyse ▾** (Analyse des notes de frais) · **Configuration ▾** (Paramètres · Catégories de
  notes de frais).
- **E-60 Mes notes de frais** (`E-60-mes-notes-de-frais-list.jpg`, +metrics): control panel buttons **Nouveau** (with
  split ▾) · **Charger** (primary) · **Créer le rapport** (secondary, wraps on 2 lines → the control panel is 124 high);
  facet **Mes notes de frais**; views List · Kanban · Graphique · Tableau croisé dynamique · Activity. **Summary band**
  under the control panel (h 79): three amounts "0,00 DH" (21/500 `#714b67`) over bold labels **à soumettre** › **en
  cours de validation** › **à rembourser**, separated by big `fa-angle-right` chevrons (42 px). Columns: Date de la
  dépense · Description · Employé (avatar) · Payé par · Activités · Distribution Analytique · 📎N · Total · Statut
  (pill **Fait** green) · toggle; footer total. Search: Filtres Mes notes de frais · Mon équipe | À rapporter · Refusée
  | Date de la note de frais ▸ | Anciens employés; Regrouper par Employé · Catégorie · Statut · Date de la note de
  frais ▸.
- **E-61 Expense form, Fait** (`E-61-expense-form-fait.jpg`, +metrics): header **Voir le rapport** (primary) · **Joindre
  le reçu**; statusbar À rapporter › À soumettre › Soumis › Approuvé › **Fait**. Label "Description" 14/400 over h1;
  left: Catégorie (teal link) · Total · Taxes comprises ? (amount pushed right) · Employé (avatar tile + teal link) ·
  Payé par (radio Employé (à rembourser) / Société, greyed in read-only); right: Date de la dépense · Date comptable ·
  Compte ? (teal link) · Distribution Analytique. Chatter below.
- **E-62 Rapports** (`E-62-rapports-list.jpg`, +metrics): title "Toues les rapports" (sic); buttons Nouveau · Charger;
  views List · Kanban · Tableau croisé dynamique · Graphique. **Search panel** with a *checkbox* section **☑ STATUT**:
  À soumettre (1) · Soumis · Approuvé · Comptabilisé · Fait (3) · ☐ Refusée (teal checkboxes 14×14, counters right) and
  a category section **EMPLOYÉ** (Tous + one row per employee). Columns: Employé (avatar + teal name) · Rapport de note
  de frais · Activités · Total · Statut · Statut du paiement. A row in state *À soumettre* is all teal-blue
  `#0180a5`; pills À soumettre `#17a2b8`, Fait / Payé `#28a745`.
- **E-63 Report form** (`E-63-rapport-form-a-soumettre.jpg`, `-fait-paye.jpg`, +metrics): statusbar À soumettre ›
  Soumis › Approuvé › Comptabilisé › Fait. *À soumettre*: header **Soumettre au manager** (primary), smart button
  **Notes de frais N**, editable; gear: Rapport de notes de frais · Dupliquer · Supprimer. *Fait*: no header button,
  smart buttons **Pièce comptable N** · **Notes de frais N**, green diagonal ribbon **PAYÉ** top-right (17.5/700 white
  on `#28a745`). Label "Résumé de la note de frais" over h1; Employé · Payé par · Mode de paiement ? | Manager · Date
  comptable. Tab **Note de frais**: embedded list Date de la dépense · Catégorie · Description · Client à refacturer ·
  📎 · Distribution Analytique · Taxes (tag pill) · Sous-total + × (draft) and "Ajouter une ligne"; totals block at the
  bottom right (Montant hors taxes · Taxes · Total · Montant dû), top border `#d8dadd`.
- **E-64 Catégories de notes de frais** (product.product): Nom · Référence interne · Note interne · Prix de vente ·
  Coût · Taxes fournisseur (tag pill) · Refacturer les dépenses; 8 records; views List · Kanban.

## E-70 … E-74 Paie

- Navbar: **Paie** · **Tableau de bord** (direct) · **Contrats ▾** (Contrats · Saisies sur salaire) · **Prestations ▾**
  (Prestations · Congés à rapporter) · **Fiches de paie ▾** (A payer · Toutes les fiches de paie · Lots) · **Analyse ▾**
  (Paie · Analyse des prestations · Rapport de saisies sur salaire) · **Configuration ▾** (Paramètres · `#`Prestations:
  Types de prestations · Temps de travail · `#`Salaire: Types de structure · Structures · Règles · Paramètres de la
  règle · Autres types d'entrée · Types d'ajustement salarial).
- **E-70 Tableau de bord** (`E-70-paie-dashboard.jpg`, +metrics): client action, **no control panel**. Grid of white
  cards (b 0.67 `#000`/13 %, square corners), titles h2 21/500 `#111827`: **Avertissements** (list-group rows "N ·
  label": Employés sans contrats en cours · Employés sans numéro d'identification) · **Lots** (+ teal link **Tous**
  right) · right column a tabbed **Note** editor (tab "Note ×" + "+" to add a tab; rich text) · second row **Coût pour
  l'employeur** and **Tendance des employés**, each with an "Annuel ◯ Mensuel" switch and a bar chart of the last 3
  months (grey sample bars).
- **E-71 Fiches de paie** (`E-71-fiches-de-paie-empty.jpg`): "Fiches de paie de l'employé", facet group-by **Lot**;
  List · Kanban · Activity; columns Référence · Employé · Nom du lot · Salaire de base · Salaire brut · Salaire net ·
  Statut; empty "Créer un nouveau document" over blurred sample groups.
- **E-72 Lots** — Nom · Date de début · Date de fin · Statut · Nombre de fiches de paie; empty, same illustration.
- **E-73 Structures salariales** — facet group-by **Type de structure**; Nom · Règles salariales · Pays; 2 groups
  (1 each).
- **E-74 Saisies sur salaire** — Employés · Description · Type · Montant mensuel · Date de début · Statut; empty.

## E-90 … E-93 Settings blocks (`E-90-settings-employes.jpg` … `E-93-settings-notes-de-frais.jpg`)

Same anatomy as P-01 (parametres.md). Labels only, nothing ticked:
- **Employés:** `#`Employés — Contrôle des présences (☑ Sur base des présences ☑ Basé sur le statut de l'utilisateur
  dans le système) · Contrôle des présences avancé · Gestion des compétences · Télétravail; `#`Organisation
  professionnelle — Horaire de l'entreprise (select + →); `#`Mise à jour de droits des employés — Edition de
  l'employé.
- **Paie:** `#`Paie — Règles de paie (→ Choisissez une localisation pour la paie); `#`Comptabilité — Entrées de règles
  de paie · Paie SEPA · Lot de lignes de mouvement de compte; `#`Congés — Congés reportés (Responsable); `#`Paie —
  Délai de préavis du contrat · PDF de la fiche de paie · Délai d'expiration du permis de travail ….
- **Présences:** `#`Modes — Mode kiosque (select "Code-barres / RFID et sélection manuelle") · Présences depuis le
  backend; `#`Paramètres kiosque — Source du code-barres · Afficher l'heure (N secondes) · Identification PIN de
  l'employé · URL présence kiosque (read-only URL box + primary **Copier**, + a line about refreshing it);
  `#`Heures supplémentaires — Nombre d'heures supplémentaires.
- **Notes de frais:** `#`Notes de frais — Emails entrants (Alias … @domain select) · Rembourser sur la fiche de paie ·
  Numérisation des notes de frais (OCR) (radio Ne pas numériser / Numériser sur demande uniquement / Numériser
  automatiquement; → Acheter des crédits · → Voir mes services) · Catégorie par défaut; `#`Comptabilité — Journal des
  notes de frais de l'employé · Modes de paiement.

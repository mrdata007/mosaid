# CRM — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/crm/` (git-ignored — the Équipes card shows sales figures). Shared chrome: `00-global.md`. **No company
data here.** ID prefix: **CR-**. Models: `crm.lead`, `crm.stage`, `crm.team`, `crm.tag`, `crm.lost.reason`,
`crm.iap.lead.mining.request`, `mail.activity.plan`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README + brief extras (no stage move, no Gagné / Perdu, no composer, no map).
Views by URL; one look-only new opportunity form (opened by URL `view_type=form`, not the kanban quick-create) left with
**↺** (it showed ☁ / ↺ from the start — default values).
**Never clicked:** **Générer des pistes** (lead-mining wizard, spends IAP credits), kanban column **+** (quick create),
column drag, priority stars, statusbar stages, **Nouveau devis** · **Gagné** · **Perdu** (form header), the **Carte**
(map) view of the pipeline (README: map views geocode), Équipes card **Pipeline** button / *Devis* / *Commandes à
facturer* links / *Cliquez ici pour définir un objectif de facturation* (inline edit) / card ⋮, settings
**Mettre à jour les probabilités**, **Acheter des crédits**, **Voir mes services**, every settings checkbox.

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| crm.lead | 0 · 0 · 0 | 0 · 0 · 0 |
| crm.stage | 4 · 0 · 0 | 4 · 0 · 0 |

**Empty app:** no lead / opportunity. 4 stages (Nouveau · Qualifié · Proposition · Gagné), 3 sales teams, 1 tag,
3 lost reasons.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| CR-00 | Top menus | navbar | documented | — |
| CR-01 | Pipeline kanban, empty over sample cards | Vente › Mon pipeline | documented (+metrics) | CR-01-pipeline-kanban-empty |
| CR-02 | Pipeline list (sample rows) | switcher | documented (labels) | — |
| CR-03 | Équipes (sales team dashboard card) | Vente › Équipes | documented | CR-03-equipes-kanban |
| CR-04 | Mes activités (list, sample) | Vente › Mes activités | documented (labels) | — |
| CR-10 | New opportunity form — discarded ↺ | Pipeline › form URL | documented (+metrics) | CR-10-new-opportunite-form |
| CR-20 | Prévision (kanban by month, sample) | Analyse › Prévision | documented | CR-20-prevision-kanban-empty |
| CR-21 | Analyse du pipeline (graph, empty) | Analyse › Pipeline | documented (labels) | — |
| CR-22 | Analyse des pistes (graph, empty) | Analyse › Pistes | documented (labels) | — |
| CR-23 | Activités (graph, empty) | Analyse › Activités | documented (labels) | — |
| CR-30 | Équipes commerciales list | Configuration | documented (labels) | — |
| CR-31 | Étiquettes list | Configuration › Pipeline | documented (labels) | — |
| CR-32 | Motifs de la perte list | Configuration › Pipeline | documented (labels) | — |
| CR-33 | Demandes de prospection de pistes (empty) | Configuration › Génération de pistes | documented (labels) | — |
| CR-34 | Plans de la piste (empty) | Configuration › Plans d'activité | documented (labels) | — |
| CR-90 | Paramètres › CRM | Configuration › Paramètres | documented (labels) | — |
| — | Mes devis · Clients | Vente | not captured: Ventes / Contacts screens (`ventes.md`, `contacts.md`) | — |
| — | Types d'activités | Configuration | not captured: same list as PR-51 (`projet.md`) | — |
| — | Pipeline **Carte** view | switcher | not opened (map view writes geocodes) | — |
| — | Pipeline Calendar / Pivot / Graph / Activity | switcher | not captured (anatomy = G-21 / E-03; empty) | — |

---

## CR-00 Menus

Navbar: **CRM** · **Vente ▾** (Mon pipeline · Mes activités · Mes devis · Équipes · Clients) · **Analyse ▾** (Prévision ·
Pipeline · Pistes · Activités) · **Configuration ▾** (Paramètres · Équipes commerciales · Types d'activités · Plans
d'activité · *Pipeline* header: Étiquettes · Motifs de la perte · *Génération de pistes* header: Demandes de prospection
de pistes).

## CR-01 Pipeline kanban — `CR-01-pipeline-kanban-empty.jpg` (+metrics)

Control panel: primary **Nouveau** · secondary **Générer des pistes** · title **Pipeline** + gear. Search with default
facet **Mon pipeline** (filter icon, `#e7e9ed` facet, r 4). Views: **Kanban\*** · List · Calendar · Tableau croisé
dynamique · Graphique · Carte · Activity.
Columns 300 wide: title 16.8/500 `#111827` + **+** (quick add, right); under the title a progress bar (grey) and the
column's expected-revenue sum on the right (sample: "85 653", "282k"). Sample cards: REF000N bold, amount, contact,
tag pills, 3 priority stars, activity icon, avatar.
Empty state: **Créez une opportunité pour commencer à utiliser votre pipeline.** / "Utilisez le bouton *Nouveau* ou
envoyez un e-mail à **info@‹domain›** pour tester la passerelle de messagerie." (alias = teal bold link).
**Search** — Filtres: Mon pipeline · Non assigné · Opportunités ouvertes | Date de création ▸ · Date de clôture ▸ |
Gagné · Perdu | Archivé | Ajouter un filtre personnalisé. Regrouper par: Vendeur · Équipe commerciale · Étape · Ville ·
Pays · Motif de la perte · Campagne · Moyenne · Source | Date de création ▸ · Date de clôture prévue ▸ · Date de
clôture ▸ | Propriétés ▸ | custom group select (53 fields). Favoris: Enregistrer la recherche actuelle.

## CR-02 … CR-04

- **List**: Nouveau · Générer des pistes; columns Opportunité · Nom du contact · Email · Vendeur · Revenu espéré · Étape;
  10 sample rows; same empty text.
- **Équipes** (`CR-03`): title "Équipes" + gear, no Nouveau, pager `1-1 / 1`, no switcher. One card 405 wide: team name
  bold + ⋮; ✉ alias line; primary **Pipeline** button; right teal links "N Devis" (amount right-aligned) and "N Commandes
  à fac…" (ellipsis); weekly bar chart (5 grey bars, x labels "19-25 oct." … "16-22 nov."); grey footer band with teal
  link "Cliquez ici pour définir un objectif de facturation".
- **Mes activités**: default facet **Mes activités**; views List\* · Kanban · Graphique · Tableau croisé dynamique ·
  Calendar · Activity; columns Opportunité · Nom du contact · Email · Revenu espéré · Étape; empty: "Il semblerait que
  vous n'ayez rien de planifié." / "Planifiez des activités pour garder une trace de tout ce que vous avez fait."

## CR-10 New opportunity — `CR-10-new-opportunite-form.jpg` (+metrics)

Breadcrumb "Pipeline / Nouveau" + gear + ☁ + ↺. Smart button (control-panel centre) **Devis 0**. Header left: primary
**Nouveau devis** · secondary **Gagné** · **Perdu**; right the stage statusbar **Nouveau** (current: bg `#e6f2f3`, border
`#017e84`) › Qualifié › Proposition › Gagné. Sheet: big name input placeholder "par ex. Tarification de produit" (with a
Grammarly-type browser badge — not Odoo); **Revenu espéré** "DH0,00" (21/500) "à" **Probabilité** "0,00 %"; left
Client ? · Email · Téléphone; right Vendeur (current user avatar) · Date de clôture prévue ? (+ 3 priority stars) ·
Étiquettes ?. Tabs **Notes internes** ("Ajouter une description...") · **Informations supplémentaires**: *Information de
contact* (Nom de la société ? · Adresse · Site Web ? · Langue · Nom du contact · Poste · Mobile), *Marketing* (Campagne
? · Médium ? · Source ? · Recommandé par), *Suivi* (Équipe commerciale · Jours pour assigner · Jours pour clôturer).

## CR-20 … CR-23 Analyse

| ID | Title | Views | Default facets | Empty state |
|---|---|---|---|---|
| CR-20 | Prévision (`CR-20`) | Kanban\* · Graphique · Tableau croisé dynamique · List | Prochaines clôtures · Mon pipeline · ⧉ Date de clôture prévue: Mois | kanban columns per month (novembre 2026 … février 2027, sums "228k"…) over sample; **Aucune possibilité à afficher !** / "Définissez facilement les dates de clôture prévues et visualisez vos flux de revenus." Control panel buttons wrap (Nouveau / Générer des pistes 74 px tall, title cut to "P…"). |
| CR-21 | Analyse du pipeline | Graphique\* · Tableau croisé dynamique · Cohort · List | Créé le: 2026 | **Aucune donnée trouvée !** / "Utilisez ce menu afin d'avoir un aperçu de votre pipeline." |
| CR-22 | Analyse des pistes | Graphique\* · Tableau croisé dynamique · List | Actif ou Inactif · Créé le: 2026 | **Aucune donnée trouvée !** / "Cette analyse montre combien de pistes ont été créées par mois." |
| CR-23 | Activités | Graphique\* · Tableau croisé dynamique · List | 12 derniers mois | **Pas encore de données !** / "Commencez à planifier des activités sur vos opportunités" |

## CR-30 … CR-34 Configuration lists

| ID | Title | Columns | Records | Notes |
|---|---|---|---|---|
| CR-30 | Équipes commerciales | Équipe commerciale · Alias · Chef d'équipe | 3 | Nouveau; no switcher |
| CR-31 | Étiquettes | Nom de l'étiquette · Couleur | 1 | |
| CR-32 | Motifs de la perte | Description | 3 | Trop cher · Nous ne disposons pas de personnes/compétences · Pas assez de stock (defaults) |
| CR-33 | Demandes de prospection de pistes | Numéro de la demande · Nombre de pistes · Cible · Pays · Équipe commerciale · Vendeur · Étiquettes · Statut | 0 | empty: "Créer une demande de prospection de pistes" / "Générez de nouvelles pistes en fonction de leur pays, de leur secteur d'activité, de leur taille, etc." (no sample) |
| CR-34 | Plans de la piste (menu "Plans d'activité") | Nom · Nombre d'étapes · Département | 0 | empty: "Ajouter un nouveau plan" |

## CR-90 Paramètres › CRM

Block **CRM**: Revenus récurrents "Définir des plans et des revenus récurrents sur les opportunités." · Pistes "Ajouter une
étape de qualification avant de créer une opportunité" · Équipes multiples "Affecter des vendeurs à plusieurs équipes
commerciales." · Notation prédictive des pistes "Le taux de réussite est calculé en fonction de Étape, Qualité du
téléphone et Qualité de l'email pour les pistes créées à partir de [date]." + button **Mettre à jour les probabilités** ·
Assignation basée sur des règles "Assigner de manière périodique des pistes en fonction de règles". Block **Génération de
pistes**: Enrichissement de pistes "Enrichissez vos pistes avec des données sur l'entreprise en fonction de leur adresse
email." (radios Enrichir les pistes sur demande seulement / Enrichir toutes les pistes automatiquement; links Acheter des
crédits · Voir mes services) · Prospection de pistes "Générez de nouvelles pistes en fonction de leur pays, de leur
secteur d'activité, de leur taille, etc." (same two links) · Visites en pistes "Convertir les visiteurs de votre site
internet en pistes et enrichir les données sur base de leur adresse IP".

## Trial run — `mosaid-test-2` (2026-11-18)
**Not captured: the CRM app is not installed in the trial** (no CRM icon on the home grid; installing apps is
forbidden to the agent). Pipeline, quick add, lead form, "Marquer comme perdu" + lost reasons and Gagné stay open.
Needs CRM installed in the trial (Ali), then one more run.

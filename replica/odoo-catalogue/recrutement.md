# Recrutement — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/recrutement/` (git-ignored). Shared chrome: `00-global.md`. **No company data here.** ID prefix: **RE-**.
Models: `hr.job`, `hr.applicant`, `hr.contract.type`, `hr.applicant.refuse.reason`, report `hr.recruitment.report`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README + brief extras (no apply, no stage move). Views by URL; *Créer un
poste* dialog closed with **Ignorer**; one look-only new application form (URL `view_type=form`) left with **↺**.
**Never clicked:** dialog **Créer**, **Refuser** (form header), statusbar stages, evaluation stars, sample-card buttons
("N Nouvelles candidatures", ⋮), job ★, onboarding tour tips, settings **Acheter des crédits** / **Voir mes services** /
radios / checkboxes.

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| hr.job | 0 · 0 · 0 | 0 · 0 · 0 |
| hr.applicant | 0 · 0 · 0 | 0 · 0 · 0 |

**Empty app:** no job position, no application. 5 employment types and 8 refuse reasons (defaults).

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| RE-00 | Top menus | navbar | documented | — |
| RE-01 | Postes kanban (by job), empty over sample | Candidatures › Par poste | documented | RE-01-postes-kanban-empty |
| RE-02 | *Créer un poste* dialog — Ignorer | Par poste › Nouveau | documented (+metrics) | RE-02-creer-poste-dialog |
| RE-10 | Candidatures list (grouped by stage, sample) | Candidatures › Toutes les candidatures | documented | RE-10-candidatures-list-empty |
| RE-11 | New application form — discarded ↺ | form URL | documented | RE-11-new-candidature-form |
| RE-20 | Analyse du recrutement (graph, empty) | Analyse | documented (labels) | — |
| RE-21 | Analyse des sources | Analyse | documented (labels) | — |
| RE-22 | Analyse du temps par étape | Analyse | documented (labels) | — |
| RE-23 | Performance de l'équipe | Analyse | documented (labels) | — |
| RE-30 | Types d'emploi list | Configuration › Postes | documented (labels) | — |
| RE-31 | Raisons de refus list | Configuration › Candidatures | documented (labels) | — |
| RE-90 | Paramètres › Recrutement | Configuration › Paramètres | documented (labels) | — |
| — | Départements · Types d'activités | Configuration | not captured: Employés app / same list as PR-51 | — |
| — | Candidatures Kanban / Pivot / Graph / Calendar / Activity | switcher | not captured (empty; anatomy = G-21 / E-03) | — |

---

## RE-00 Menus

Navbar: **Recrutement** · **Candidatures ▾** (Par poste · Toutes les candidatures) · **Analyse ▾** (Analyse du recrutement ·
Analyse des sources · Analyse du temps par étape · Performance de l'équipe) · **Configuration ▾** (Paramètres · *Postes*:
Types d'emploi · *Candidatures*: Raisons de refus · *Employés*: Départements · *Activités*: Types d'activités).

## RE-01 Postes kanban — `RE-01-postes-kanban-empty.jpg`

Nouveau · title **Postes** + gear; no default facet; views Kanban\* · List. Left search panel 220 wide ("Tous"). Sample job
cards (two columns, coloured left border): ★ + REF000N, recruiter name, ✉ alias; primary-look button "N Nouvelles
candidatures"; right block "N À recruter / N Candidatures / N Activités d'aujourd'hui / N Activités en retard" (the last
in red); ⋮ top-right.
Empty: **Prêt à recruter plus efficacement ?** / "Créons une offre d'emploi."
**Search** — Filtres: Mes favoris · Mes postes : | Archivé | Ajouter un filtre personnalisé. Regrouper par: Département · Type
d'emploi | custom group select (31 fields). Favoris: Enregistrer la recherche actuelle.

## RE-02 Créer un poste — `RE-02-creer-poste-dialog.jpg` (+metrics)

Modal 650×288: title **Créer un poste** + ×. **Poste** input "par ex. Directeur Commercial" + teal FR; **Email de la
candidature ?** alias "par ex. Directeur-commercial" @ ‹domain›, hint (muted 76 %) "Les candidats peuvent envoyer leur CV à
cette adresse email, ceci créera automatiquement une candidature". Footer: primary **Créer** · secondary **Ignorer**.

## RE-10 Candidatures list — `RE-10-candidatures-list-empty.jpg`

Nouveau · title **Candidatures** + gear; default facet **⧉ Étape** (group-by); views List\* · Kanban · Tableau croisé
dynamique · Graphique · Calendar · Activity. Columns (truncated headers): Nom du candidat · Postulé le · Job concerné ·
Sujet / Candidature · Étape · Statut de la candidature · Évaluation · Mobile · Étiquettes · Recruteur; group rows
"▾ Nouveau (0)", "▾ ‹stage› (4)". Horizontal scrollbar at the bottom.
Empty: **Aucune candidature trouvée. Créons-en une !** / "Les candidats peuvent aussi postuler par e-mail pour gagner du
temps." / "La barre de recherche vous permet d'effectuer des recherches dans le contenu des pièces jointes, comme les CV."
**Search** — Filtres: Mes candidatures · Non assigné | En cours · Engagé | Prêt pour la prochaine étape · Bloqué · Réserver |
Disponible immédiatement | Date de création ▸ · Dernière mise à jour de l'étape ▸ | Archivé · Refusée | Ajouter un filtre
personnalisé. Regrouper par: Poste · Étape · Responsable | Date de création ▸ · Date d'embauche ▸ · Dernière mise à jour de
l'étape ▸ | Raison de refus | custom group select (47 fields).

## RE-11 New application — `RE-11-new-candidature-form.jpg`

Breadcrumb "Candidatures / Nouveau" + gear + ☁ + ↺. Header: secondary **Refuser**; right statusbar with **no current stage**
(no job yet): Nouveau › Qualification initiale › Premier entretien › Second entretien › Proposition de contrat › **...**.
Sheet: label **Sujet / Candidature ?** over a 33.6 input "par ex. Directeur commercial 2 ans d'expérience" + grey state
circle; **Nom du candidat** (big-ish placeholder "par ex. John Doe"); left Email · Téléphone · Mobile · Profil Linkedin ·
Diplôme; right Interviewers · Recruteur · Évaluation (3 stars) · Source ? · Médium ? · Disponibilité ? ("Disponible
immédiatement") · Étiquettes. Separators (caps 13/700): **POSTE** (Poste · Job concerné · Département) · **CONTRAT**
(Contrat · Salaire demandé ? · Salaire proposé ?, placeholders "Avantages extralégaux..."). Tab **Résumé de la
candidature** ("Motivations...").

## RE-20 … RE-23 Analyse

All: views Graphique\* · Tableau croisé dynamique; default facet **Candidat des 365 derniers jours**; title **Aucune donnée à
afficher** with:
- Analyse du recrutement — "Ces rapports vous permettent de suivre l'évolution du nombre de candidats et d'employés engagés
  au fil du temps."
- Analyse des sources — "… de comparer diverses mesures regroupées selon vos sources de candidats."
- Analyse du temps par étape — "… de vérifier les étapes chronophages de vos pipelines et d'optimiser votre flux de
  recrutement."
- Performance de l'équipe — "… de comparer les recruteurs et leurs prestations."

## RE-30 / RE-31 Configuration lists

| ID | Title | Columns | Records |
|---|---|---|---|
| RE-30 | Types d'emploi | Nom · Pays | 5: Permanent · Temporaire · Saisonnier · Temps plein · Temps partiel |
| RE-31 | Raisons de refus | Description · Modèle d'email | 8: Ne répond pas aux prérequis du poste. · Le candidat n'est plus intéressé · Le candidat a reçu une meilleure offre · Problèmes de langue · Fonction déjà remplie · Dupliquer · Spam · Refusé par le candidat : salaire (templates "Recrutement : Refuser" / "Recrutement : Plus intéressé") |

## RE-90 Paramètres › Recrutement

**Publication d'offres d'emploi**: Publication en ligne "Publiez les offres d'emploi sur votre site web". **Processus de
recrutement**: Envoyer un sondage d'entretien "Envoyez un sondage d'entretien au candidat pendant le processus de
recrutement" · Envoyer le SMS "Envoyez des sms à vos contacts" (+ Acheter des crédits) · Affichage des CV "Afficher le CV sur
le formulaire de candidature" · Numérisation des CV (OCR) "Numérisez votre CV pour extraire automatiquement le nom et
l'email." (radios Ne pas numériser · Numériser sur demande uniquement · Numériser automatiquement; links Acheter des crédits ·
Voir mes services).

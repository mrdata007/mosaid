# Sondages — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/sondages/` (git-ignored). Shared chrome: `00-global.md`. **No company data here.** ID prefix: **SO-**.
Models: `survey.survey`, `survey.user_input`, `survey.question`, `survey.question.answer`, `survey.user_input.line`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README + brief extras (no start / answer). Views by URL; the one survey
opened by URL id (look only, no unsaved mark); one look-only new survey form left with **↺**. Survey tabs clicked only to
read labels.
**Never clicked:** kanban card **Partager** · **Tester** · **Voir les résultats** · **Démarrer la session en direct**, form
header **Partager** · **Tester** · **Créer une session en direct** · **Imprimer** · **Fermer**, survey-type radios, question
rows / ⧉ duplicate / 🗑 / drag handles, **Ajouter une question** · **Ajouter une section**, the image placeholder, smart
button *Participations*, chatter (Envoyer un message · Note · WhatsApp · Activités · Suivre).

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| survey.survey | 1 · 0 · 0 | 1 · 0 · 0 |
| survey.user_input | 0 · 0 · 0 | 0 · 0 · 0 |

**Content:** one survey (a 3-question feedback form, never answered).

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| SO-00 | Top menus | navbar | documented | — |
| SO-01 | Sondages kanban (row cards) | Sondages | documented (+metrics) | SO-01-sondages-kanban |
| SO-10 | Survey form (Questions tab) | row (URL id) | documented | SO-10-sondage-form |
| SO-11 | New survey form — discarded ↺ | form URL | documented (half-size screenshot) | SO-11-new-sondage-form-half |
| SO-20 | Participations list (empty) | Participations | documented (labels) | — |
| SO-30 | Questions list | Questions & Réponses › Questions | documented (labels) | — |
| SO-31 | Valeurs suggérées (grouped by question) | Questions & Réponses | documented (labels) | — |
| SO-32 | Réponses détaillées (empty) | Questions & Réponses | documented (labels) | — |
| — | Sondages list / Activity | switcher | not captured (anatomy = G-21 / E-03) | — |
| — | Settings | — | none: no Configuration menu | — |

---

## SO-00 Menus

Navbar: **Sondages** · **Sondages** (direct) · **Participations** (direct) · **Questions & Réponses ▾** (Questions · Valeurs
suggérées · Réponses détaillées).

## SO-01 Sondages kanban — `SO-01-sondages-kanban.jpg` (+metrics)

Nouveau · title "Sondages" + gear; pager `1-1 / 1`; views Kanban\* · List · Activity. **Cards are full-width rows**
(1280×144, white, bottom border): left title 14/500 (wraps) · four stat columns, number on top (14/500) and muted label
below: "3 Questions" · "00:00 Durée moyenne" · teal "0 Inscrit" · teal "0 Terminé"; right four tall secondary buttons
(95 px, bg `#e7e9ed`, labels wrap): **Partager** · **Tester** · **Voir les résultats** · **Démarrer la session en
direct**; activity clock bottom-right.
**Search** — Filtres: Est une certification · N'est pas une certification | Archivé | Ajouter un filtre personnalisé.
Regrouper par: Responsable | custom group select (31 fields). Favoris: Enregistrer la recherche actuelle.

## SO-10 Survey form — `SO-10-sondage-form.jpg`

Breadcrumb "Sondages / ‹title›" + gear; pager `1 / 1`; smart button **Participations 0**. Header: primary **Partager** ·
secondary **Tester** · **Imprimer** · **Fermer**. Sheet: radio row ● Sondage ○ Session en direct ○ Évaluation ○
Personnalisé; title 33.6 + teal FR; image placeholder (camera +) top-right 90×90 with border; **Responsable** (avatar).
Tabs **Questions** (list ⠿ · Titre · Type de question · ⧉ · 🗑, links **Ajouter une question** · **Ajouter une section**;
types seen: "Choix multiples : une seule réponse possible", "Valeur numérique", "Matrice") · **Options** (*Questions*:
Pagination ● Une page par question / Une page par section / Une page avec toutes les questions · Afficher la progression
comme ? Pourcentage restant / Numéro · Sélection de questions ? Toutes les questions / Aléatoire par section · Autoriser le
roaming ?; *Participants*: Mode d'accès · Connexion requise ? …) · **Description** · **Message de fin** (rich text).
Chatter: Envoyer un message · Note · **WhatsApp** · Activités | 🔍 📎 followers Suivre.
**New survey** (SO-11): header **Partager** · **Créer une session en direct** · Imprimer · Fermer; type radio defaults to
**Personnalisé**; title placeholder "par ex. Sondage de satisfaction"; empty Questions list; ☁ ↺ shown from the start.

## SO-20 … SO-32 Lists

| ID | Title | Views | Columns | Empty / records |
|---|---|---|---|---|
| SO-20 | Participations | List\* · Kanban; facet *Sondage* (group) | Créé le · Sondage · Contact · Email · Tentative n° · Date limite · Quizz réussi · Note (%) · Statut | **Pas encore de réponses !** / "Vous pouvez partager vos liens par différents moyens : email, raccourci d'invitation, présentation en direct, ..." |
| SO-30 | Questions | List (no Nouveau) | Titre · Sondage · Type de question | 3 |
| SO-31 | Valeurs suggérées | List, grouped by facet *Question* (3 groups) | Question · Réponse | 3 groups |
| SO-32 | Réponses détaillées | List; facet *Sondage > Entrée pour l'utilisateur* | Sondage · Entrée pour l'utilisateur · Question · Créé le · Type de réponse · Ignoré | "Aucune ligne de saisie pour l'utilisateur trouvée" |

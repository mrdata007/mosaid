# Rendez-vous — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/rendez-vous/` (git-ignored). Shared chrome: `00-global.md`. **No company data here.** ID prefix: **RV-**.
Models: `appointment.type`, `appointment.invite`, `appointment.resource`, `calendar.event` (bookings), `calendar.alarm`,
`resource.calendar.leaves`, report `appointment.report`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README + brief extras (no booking). Views by URL; one look-only new
appointment-type form (URL `view_type=form`) left with **↺**; its tabs clicked only to read labels.
**Never clicked:** onboarding banner buttons **Configurer** · **Aperçu** · **Connecter** and its **×** (close = confirm dialog
"Masquer les conseils d'intégration", writes a flag), form header **Aperçu** (opens the public booking page) and **Partager**
(creates an invite link), smart button *Rendez-vous*, **Ajouter des jours de fermeture**, Gantt cells, every radio /
checkbox / schedule line / 🗑 in the new form.

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| appointment.type | 0 · 0 · 0 | 0 · 0 · 0 |
| calendar.event | 0 · 0 · 0 | 0 · 0 · 0 |

**Empty app:** no appointment type, resource, invite or booking. 8 default reminders.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| RV-00 | Top menus | navbar | documented | — |
| RV-01 | Rendez-vous en ligne kanban: onboarding banner + empty illustration | Rendez-vous en ligne | documented (+metrics) | RV-01-rendez-vous-kanban-onboarding |
| RV-02 | Same, list | switcher | documented (labels) | — |
| RV-10 | New appointment type form — discarded ↺ | form URL | documented (+metrics) | RV-10-new-rendez-vous-form |
| RV-20 | Réservations de ressources (Gantt day, empty) | Planifier | documented | RV-20-reservations-ressources-gantt |
| RV-21 | Réservations du personnel (Gantt, empty) | Planifier | documented (labels) | — |
| RV-30 | Analyse › Rendez-vous en ligne (pivot, empty) | Analyse | documented (labels) | — |
| RV-31 | Partager les liens (list, empty over sample) | Analyse | documented (labels) | — |
| RV-40 | Invitations au rendez-vous (empty) | Configuration | documented (labels) | — |
| RV-41 | Ressources (empty) | Configuration | documented (labels) | — |
| RV-42 | Rappels = Alarme du calendrier list | Configuration | documented (labels) | — |
| RV-43 | Congé de la ressource (list, empty) | Configuration | documented (labels) | — |
| — | Settings | — | none: no Paramètres menu in this app | — |

---

## RV-00 Menus

Navbar: **Rendez-vous** · **Rendez-vous en ligne** (direct) · **Planifier ▾** (Réservations des ressources · Réservations
du personnel) · **Analyse ▾** (Rendez-vous en ligne · Partager les liens) · **Configuration ▾** (Invitations au rendez-vous ·
Ressources · Rappels · Congés de la ressource).

## RV-01 / RV-02 Rendez-vous en ligne — `RV-01-rendez-vous-kanban-onboarding.jpg` (+metrics)

Nouveau · title "Rendez-vous en ligne" + gear; default facet **Récurrent**; views Kanban\* · List.
**Onboarding banner** (full width, 203 tall, light grey, × top-right): three steps joined by a gradient line (red → blue)
with isometric illustrations (gear · magnifier · calendar "31"): **Définir vos disponibilités** / "pour automatiser les
rendez-vous" [Configurer] · **Obtenir votre lien** / "pour programmer des rendez-vous" [Aperçu] · **Connecter votre
calendrier** / "Avec Outlook ou Google" [Connecter] — step titles 15.4/500, buttons outline grey-blue.
Below: empty state with a laptop mock-up of the public booking page ("Schedule Dental Care Appointment with Ryan", month
grid, time slots) and texts **Aucun rendez-vous configuré** / "Partager le lien du calendrier permettant aux personnes de
réserver des réunions avec vous, votre équipe ou une ressource."
List columns: Titre du rendez-vous · Emplacement · Fuseau horaire.
**Search** — Filtres: Mes rendez-vous | Récurrent · Ponctuel | À toute heure | Archivé | Ajouter un filtre personnalisé.
Regrouper par: Fuseau horaire · Type | custom group select (32 fields). Favoris: Enregistrer la recherche actuelle.

## RV-10 New appointment type — `RV-10-new-rendez-vous-form.jpg` (+metrics)

Breadcrumb "Rendez-vous en ligne / Nouveau" + gear + ☁ + ↺; smart button **Rendez-vous 0**. Header: primary **Aperçu** ·
secondary **Partager**. Sheet: label **Titre du rendez-vous** over a 33.6 input "par ex. "Demonstration technique"." + FR.
Left: Durée "01:00 heures" · Programmation "Min 01:00 heures avant" / "Max in 15 jours ou du [Date]" · Autoriser
l'annulation "Jusqu'au 01:00 heures avant". Right: Disponibilité le (radios ● Utilisateurs ○ Ressources) · Utilisateurs
(current user tag) · Affichage en frontend ? (● Aucune photo ○ Montrer les photos) · User Assign Method ? (● Pick
User/Resource then Time ○ Select Time then auto-assign — **English labels in this build**).
Tabs: **Planifier** (list Chaque · De → Vers · 🗑; default lines Lundi 09:00→12:00, Lundi 14:00→17:00, …) · **Options**
(Fuseau horaire ? · Emplacement · Lien de vidéoconférence ? · Paiement à l'avance ? · Limiter aux heures de travail ·
Créer des opportunités ? · Rappels · Email de confirmation ? · Email d'annulation ? · CC à ? · Autoriser les invités ?) ·
**Questions** (list of questions) · **Messages** (Message d'introduction ? · Message supplémentaire lors de la
confirmation ?).

## RV-20 / RV-21 Planifier — `RV-20-reservations-ressources-gantt.jpg`

Nouveau · title + gear; views Gantt\* · List. Toolbar: primary **Ajouter des jours de fermeture** · Aujourd'hui · ← **Jour
▾** → · "mercredi 18 novembre 2026". Header "Ressources" + hour columns 0…23 (current hour column highlighted light
yellow, orange border). Empty: **Aucun rendez-vous ou ressource n'a été trouvé.** (smiling document illustration; no
sample rows). *Réservations du personnel* is identical (model `calendar.event`).

## RV-30 … RV-43 Lists

| ID | Title | Views | Columns | Empty / records |
|---|---|---|---|---|
| RV-30 | Rendez-vous en ligne (analysis) | Tableau croisé dynamique\* · Graphique · Calendar · List; facet *Rendez-vous* | — | **Pas encore de données !** / "Programmez des rendez-vous pour avoir des statistiques" |
| RV-31 | Partager les liens | List (no Nouveau) | Type de rendez-vous · Restreindre à l'utilisateur · Restreindre à la ressource · URL du lien · # Réservations | sample rows; **Pas encore de liens partagés !** / "Configurer des liens qui permettent de réserver des rende-vous avec des paramètres personnalisés (par ex. seul un utilisateur spécifique, une liste de types de rendez-vous...)" (typo "rende-vous" is Odoo's) |
| RV-40 | Invitations au rendez-vous | List | Titre du rendez-vous · Fuseau horaire | sample; **Aucune disponibilité personnalisée partagée !** / "Créez des invitations à la volée à partir de votre calendrier et partagez-les avec n'importe qui en utilisant le bouton Partager les disponibilités." |
| RV-41 | Ressources | List | Ressource du rendez-vous · Capacité | sample; **Créer une ressource de rendez-vous** / "Les ressources du rendez-vous sont les lieux ou l'équipement que les personnes peuvent réserver (par ex. tables, terrains de tennis, salles de réunion...)" |
| RV-42 | Alarme du calendrier (menu "Rappels") | List | Type · Rappeler avant · Unité | 8: Notification 15 Minutes · 30 Minutes · 1 Heures · 2 Heures · 1 Jours · Email 3 Heures · Email 6 Heures · SMS 1 Heures |
| RV-43 | Congé de la ressource | List\* · Calendar | Motif · Ressource · Heures de travail · Date de début · Date de fin · Type de prestation | 0, plain empty list (no helper) |

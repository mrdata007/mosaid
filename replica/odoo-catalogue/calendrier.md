# Calendrier (+ Rendez-vous menus) — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/calendrier/` (git-ignored). Shared chrome: `00-global.md`. **No personal data here.** ID prefix:
**CA-**. Models: `calendar.event`, `calendar.attendee`, `calendar.filters`, `appointment.type`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README "Views that write by themselves" + brief extras (no
accept/decline, no scheduling). Views opened by URL; one look-only Nouveau (meeting) left with ↺.
**Never clicked:** any calendar cell (quick-create), *Partager les disponibilités* and its split ▾ (creates an
appointment invite), the banner **Ajouter** / **Connecter** (Outlook/Google = outside account, list D), banner ✕
(stores a user preference), *Configurer* / *Aperçu* on the Rendez-vous banner, attendee filter checkboxes (write
`calendar.filters`), EMAIL / SMS buttons and *+réunion Odoo* in the form, settings checkboxes.

## Incidents: none

**Counts** (`search_count`; all · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| calendar.event | 0 · 0 · 0 | 0 · 0 · 0 |
| calendar.attendee | 0 · 0 · 0 | 0 · 0 · 0 |
| calendar.filters | 0 · 0 · 0 | 0 · 0 · 0 |
| appointment.type | 0 · 0 · 0 | 0 · 0 · 0 |

**Empty app:** no meeting, no appointment type.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| CA-00 | Top menus | navbar | documented | CA-00-menu-configuration |
| CA-01 | Réunions calendar (week, empty) + banner + sidebar + search + scale menu | Calendrier | documented (+metrics) | CA-01-calendar-week |
| CA-02 | Réunions list (empty state over sample rows) + optional columns | view switcher | documented | CA-02-reunions-list-empty |
| CA-03 | New meeting form — discarded ↺ | Nouveau | documented (+metrics) | CA-03-new-reunion-form |
| CA-10 | Rendez-vous en ligne (kanban, empty, onboarding banner) | Rendez-vous | partial (labels) | CA-10-rendez-vous-empty |
| CA-11 | Tous les rendez-vous (graph, empty) | Analyse › Tous les rendez-vous | documented | CA-11-tous-rdv-graph-empty |
| CA-90 | Paramètres › Calendrier block | Configuration › Paramètres | documented (labels) | CA-90-parametres |
| — | Existing meeting form / popover, accept/decline | — | not available (0 events) and forbidden | — |
| — | New appointment type form | — | not opened: Rendez-vous app is its own catalogue item; precaution | — |

---

## CA-00 Menus — `CA-00-menu-configuration.jpg`

Navbar: **Calendrier** (31 icon) · **Calendrier** (direct) · **Rendez-vous** (direct) · **Analyse ▾** (Tous les
rendez-vous) · **Configuration ▾** (Paramètres — single item).

## CA-01 Réunions calendar — `CA-01-calendar-week.jpg` (+metrics)

- Control panel: **Nouveau** · title "Ré…" (Réunions, truncated by the next button at 1280) + gear (Connaissances ·
  Feuille de calcul) · split secondary button **Partager les disponibilités ▾** · search · view switcher **Calendar**
  (active) · **List**. No pager.
- **Onboarding banner** (grey `#f2f3f5`-ish band, 200 high, ✕ at the top right): calendar illustration on a gradient
  line (red → purple), bold "Connecter votre calendrier", "Avec Outlook ou Google", outline button **Ajouter**.
- **Calendar header** (49 high, b-bottom): ← → (grey button group) · **Semaine ▾** (Jour · Semaine · Mois · Année ·
  ☐ Afficher les week-ends) · **Aujourd'hui** · title "novembre 2026" 15.4/500 + small badge "Semaine 47"; right: a
  panel-toggle icon (shows/hides the sidebar).
- **Week grid**: day header cells 140 wide: day name caps 12/500 ("LUN.", "MAR."…) over the day number 20/500; today =
  white number on a red `#dc3545`-like circle. All-day row under the header; hour rows (7:00, 8:00…) 42 high, hours
  13 grey in the left gutter.
- **Right sidebar** 210 wide: mini month (title "novembre 2026" with ‹ ›; caps day letters L M M J V S D; today ringed
  teal on light teal; other-month days grey) then filter section **☑ Participants**: the current user (avatar + name)
  and **Calendriers de tout le monde**.
- **Search dropdown** — Filtres: Mes réunions | Date ▸ | Occupé(e) · Libre | Publique · Privé · Utilisateurs internes
  seulement | Récurrent | Rendez-vous | Archivé | Ajouter un filtre personnalisé. (No Regrouper par in calendar view.)
  Favoris: Enregistrer la recherche actuelle.

## CA-02 Réunions list — `CA-02-reunions-list-empty.jpg`

Title "Réunions" + gear. Columns: ☐ · **Sujet** · **Date de début** · **Date de fin** · **Participants** ·
**Emplacement** · **Durée** (right) · toggle. Empty state over 10 blurred sample rows (REF0001…): smiling-document
illustration, bold "Aucune réunion trouvée. Programmons-en une !", "Le calendrier est partagé entre les employés et
intégré complètement à d'autres applications comme celles des congés ou des opportunités d'affaires." Optional
columns: Organisateur · Participants · Rappels · Étiquettes · Récurrent · Confidentialité · Afficher comme ·
Emplacement · Description · Ajouter un champ personnalisé.

## CA-03 New meeting form — `CA-03-new-reunion-form.jpg` (+metrics)

Breadcrumb "Réunions / Nouveau" + gear + ☁ ↺. Label **Sujet de la réunion** over a 33.6 input (placeholder "par ex.
Déjeuner de travail"). Left group: **Lancer ?** start → end datetimes (arrow between) · **Durée** "01:00 heures ou
Toute la journée ⊙toggle" · **Récurrent** ☐ · **Emplacement** (placeholder "Réunion en ligne") · **URL de l'appel
vidéo** input + primary **⧉ Copier** button joined on the right (13/500) · teal link **+réunion Odoo** · **Étiquettes**
· **Rendez-vous** · **Confidentialité ?** "Occupé(e)" + "Public" (two selects) · **Organisateur** (avatar + user) ·
**Description** ("Ajouter une description"). Right group: **Rappels ?** · "1 Participants" + secondary buttons
**✉ EMAIL** · **▯ SMS** · "0 oui, 0 peut-être, 0 non, 1 en attente" · attendee row (avatar + name) · "Sélectionner
des participants". Chatter below (Envoyer un message · Note, "Création d'un nouvel enregistrement..."). Discarded ↺.

## CA-10 Rendez-vous en ligne — `CA-10-rendez-vous-empty.jpg`

Title "Rendez-vous en ligne" + gear, default facet **Récurrent** (filter), views Kanban (active) · List. Banner with 3
steps on a gradient line: ⚙ "Définir vos disponibilités / pour automatiser les rendez-vous" **Configurer** · 🔍
"Obtenir votre lien / pour programmer des rendez-vous" **Aperçu** · 📅 "Connecter votre calendrier / Avec Outlook ou
Google" **Connecter** (outline buttons). Below: a large laptop mock-up of the booking page (empty-state picture).

## CA-11 Tous les rendez-vous — `CA-11-tous-rdv-graph-empty.jpg`

Title + gear, no Nouveau. Views Graphique (default, line) · Tableau croisé dynamique · Calendar · List. Graph toolbar
(Mesures ▾ · Insérer dans feuille de calcul · chart-type and sort icons) greyed behind the empty state "Pas encore de
données !" / "Programmez des rendez-vous pour avoir des statistiques" over a faded sample chart. Search: same filters
as CA-01 + Regrouper par **Responsable** · **Type de rendez-vous** + custom group.

## CA-90 Paramètres — `CA-90-parametres.jpg`

Settings page opened on the **Calendrier** sidebar entry: block header "Paramètres du calendrier" (grey band); two
settings: ☐ **Calendrier Outlook ?** "Synchronisez votre calendrier avec Outlook" · ☐ **Google Agenda ?**
"Synchronisez votre calendrier avec Google Agenda". Buttons Enregistrer / Ignorer not clicked.

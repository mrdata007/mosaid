# Planning — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/planning/` (git-ignored). Shared chrome: `00-global.md`. **No company data here.** ID prefix: **PL-**.
Models: `planning.slot`, `planning.role`, `planning.slot.template`, `resource.resource` (Matériels),
`planning.analysis.report`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README "Views that write by themselves". Views by URL; one look-only
*Ajouter un poste* dialog closed with **Ignorer**.
**Never clicked:** **Publier**, **Copier semaine précédente**, **Planifier automatiquement** (control panel and dialog),
dialog **Sauvegarder** / **Publier & Envoyer** / **Ok**, Gantt cells (click = create), settings checkboxes,
Configuration › Employés (Employés app, catalogued in `employes.md`).

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| planning.slot | 0 · 0 · 0 | 0 · 0 · 0 |

**Empty app:** no shift, role, template or material resource. Every view shows the empty state over sample data.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| PL-00 | Top menus | navbar | documented | — |
| PL-01 | Horaire par ressource — Gantt (week), empty over sample | Horaire › Par ressource | documented (+metrics) | PL-01-horaire-gantt-empty |
| PL-02 | Same action, List (sample rows) | switcher | documented (labels) | — |
| PL-03 | Same action, Kanban (sample cards) | switcher | documented (labels) | — |
| PL-04 | Same action, Calendar (month, legend) | switcher | documented | PL-04-horaire-calendar |
| PL-05 | Horaire par rôle (Gantt grouped by role) | Horaire › Par fonction | documented (labels) | — |
| PL-06 | Planifier par bon de commande (Gantt) | Horaire › Par bon de commande | documented (labels) | — |
| PL-07 | Mon planning (Gantt, 3 default facets) | Mon planning | documented (labels) | — |
| PL-10 | *Ajouter un poste* dialog — Ignorer | Horaire › Nouveau | documented (+metrics) | PL-10-new-poste-dialog |
| PL-20 | Analyse du planning (pivot, empty) | Analyse › Analyse du planning | documented | PL-20-analyse-pivot-empty |
| PL-30 | Matériels list (empty) | Configuration › Matériels | documented (labels) | — |
| PL-31 | Rôles list (empty, illustrated helper) | Configuration › Rôles | documented (labels) | — |
| PL-32 | Modèles de poste list (empty) | Configuration › Modèles de poste | documented (labels) | — |
| PL-90 | Paramètres › Planning | Configuration › Paramètres | documented (labels) | — |
| — | Configuration › Employés | — | not captured: Employés app (`employes.md`) | — |
| — | Pivot / Graph of Horaire | switcher | not captured (anatomy = G-21 and PL-20) | — |

---

## PL-00 Menus

Navbar: **Planning** · **Horaire ▾** (Par ressource · Par fonction · Par bon de commande) · **Mon planning** (direct) ·
**Analyse ▾** (Analyse du planning) · **Configuration ▾** (Paramètres · Employés · Matériels · Rôles · Modèles de poste).

## PL-01 Horaire par ressource — Gantt — `PL-01-horaire-gantt-empty.jpg` (+metrics)

Control panel left: **four big buttons side by side, 74 px tall** (labels wrap on two/three lines because the search
bar takes the centre): primary **Nouveau** · primary **Publier** · secondary **Copier semaine précédente** · secondary
**Planifier automatiquement**; no title shown (breadcrumb squeezed out; the gear sits after them). Views: **Gantt\*** ·
Tableau croisé dynamique · Graphique · Calendar · List · Kanban.
Gantt toolbar row (on `#f9fafb`): **Aujourd'hui** · ← · **Semaine ▾** · → · range title "16 novembre 2026 - 22
novembre 2026". Header: corner cell "Horaire" (14/700, bg `#f9fafb`), day columns "lundi, 16" … "dimanche, 22";
today column bg `#fffaeb`, border `#dca665`. First row **Postes ouverts**; below, faded sample rows (lorem names) with
faded sample bars ("22/11 - 29/11 - …").
Empty state over the sample: illustration (document with smile on a purple disc), **Aucun poste trouvé. Créons-en un !**
(20.1/700) / "Planifiez vos ressources humaines et matérielles à travers des rôles, projets et bons de commandes."
(16.1/400 `#374151`).
**Search** — Filtres: Postes ouverts · Mes postes · Mon équipe · Mon département | Demandes de changement | Mes rôles ·
Mes bons de commande | Postes en conflit · Employés en congé | Employés · Matériel | Brouillon · Publié | Date de début
▸ · Date de fin ▸ | Ajouter un filtre personnalisé. Regrouper par: Département · Manager · Ressource · Rôle · Article du
bon de commande | Date de début ▸ · Date de fin ▸ | custom group select. Favoris: Enregistrer la recherche actuelle.

## PL-02 … PL-07 Other views / actions

- **List** (same action): only **Nouveau** in the control panel; columns Date de début · Temps alloué · Ressource ·
  Rôle · Article du bon de commande; 10 sample rows under the same empty state.
- **Kanban**: Nouveau only; 10 sample cards under the empty state.
- **Calendar** (`PL-04`): control panel **Publier** · **Planifier automatiquement** (no Nouveau) + title "Horaire par
  ress…" + gear; toolbar ← → **Mois ▾** **Aujourd'hui** "novembre 2026", sidebar toggle at right. Month grid with ISO
  week numbers (44…49) in the left gutter, headers LUN. … DIM., weekend columns grey, today = red disc "18". Right
  sidebar: mini month (today circled teal) + **Légende**: Publié (solid purple) · Brouillon (hatched purple).
- **Horaire par rôle**: same 4 buttons; Gantt rows grouped "Rôle indéfini" › Postes ouverts, then sample roles.
- **Planifier par bon de commande**: same 4 buttons; views Gantt · Calendar · List · Kanban · Tableau croisé
  dynamique · Graphique.
- **Mon planning**: same 4 buttons; views Gantt · Calendar · List · Kanban; default facet **Postes ouverts ou Mes
  postes ou Demandes de changement**; empty text "Retrouvez ici votre planning. Attribuez-vous des postes ouverts qui
  correspondent à vos fonctions ou indiquez votre indisponibilité."

## PL-10 Ajouter un poste — `PL-10-new-poste-dialog.jpg` (+metrics)

Modal 980×433: title **Ajouter un poste** (16.8/500) + ×. Two columns: left **Ressource** (many2one, placeholder
"Poste ouvert", teal focus line) · **Rôle ?** ("par ex. Barman") · **Article du bon de commande ?** · **Répéter ?** ☐ ·
**Enregistrer comme modèle** ☐ · free note "Note complémentaire envoyée à l'employé"; right **Date** "18/11/2026
08:00:00 → 18/11/2026 17:00:00" · **Temps alloué** "08:00 (100,00 %)". Footer: primary **Sauvegarder** · primary
**Publier & Envoyer** · secondary **Planifier automatiquement** · secondary **Ignorer** (used to close; a hidden **Ok**
also exists in the DOM).

## PL-20 Analyse du planning — `PL-20-analyse-pivot-empty.jpg`

Title "Analyse du planning" + gear; views Tableau croisé dynamique\* · Graphique. Pivot toolbar greyed (sample):
**Mesures ▾** · Insérer dans feuille de calcul · flip · expand · download. Sample pivot Total › octobre / novembre /
décembre 2026, measure "Heures allouées". Empty: **Pas encore de données !** / "Analysez l'allocation de vos
ressources entre les fonctions, les projets et les commandes client, et estimez les besoins futurs." (folder
illustration).

## PL-30 … PL-32 Configuration lists

| ID | Title | Views | Columns | Empty state |
|---|---|---|---|---|
| PL-30 | Matériels | List · Kanban | Nom · Rôles · Rôle par défaut · Temps de travail | "Aucune ressource matérielle trouvée. Créons-en un !" / "Répartissez vos ressources matérielles entre les projets et les commandes clients." (sample rows) |
| PL-31 | Rôles | List · Kanban | Nom · Ressources · Interventions · Couleur | illustrated helper: a mini Gantt picture (week of 12–18 Feb 2023, roles Barman / Serveur, open shifts) + "Aucun rôle trouvé. Créons-en un !" / "Définissez les fonctions que vos ressources exécutent (par exemple, Chef, Barman, Serveur...). Créez des équipes ouvertes pour les fonctions dont vous aurez besoin pour accomplir une mission. Ensuite, assignez ces postes ouverts aux ressources disponibles." |
| PL-32 | Modèles de poste | List · Kanban | Heures · Rôle | "Aucun modèle de poste trouvé. Créons-en un !" / "Facilitez l'encodage des postes grâce aux modèles." (sample rows) |

## PL-90 Paramètres › Planning

Block **Planning**: Autoriser la désassignation "Laissez vos employés se désassigner eux-mêmes des postes" · Planification
du projet "Planifiez l'allocation des ressources à travers les projets et estimez les échéances de manière plus
précise".

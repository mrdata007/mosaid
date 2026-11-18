# Documents — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/documents/` (git-ignored — they show project names and document thumbnails). Shared chrome:
`00-global.md`. **No company data here.** ID prefix: **DO-**. Models: `documents.document`, `documents.folder`
(Espaces de travail), `documents.facet` / `documents.tag`, `documents.workflow.rule`, `documents.share`,
`spreadsheet.template`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README. Views by URL; one record form by URL id; one look-only
Nouveau (workspace) left with ↺.
**Never clicked:** **Charger** (file picker, list D; disabled on "Tous" anyway: tooltip "Vous ne pouvez pas charger
de contenu dans cet espace de travail") and its ▾ split, document cards / thumbnails (select + open preview), the
selection circles, ★ / activity icons on cards, search-panel workspace items and *Attaché à* checkboxes (UI filter
only, but not needed), *Corbeille*, the inspector buttons, share links, *Ajouter une ligne*, trash icons, settings
fields and *Aller aux Modèles de documents à signer*.

## Incidents: none

**Counts** (`search_count`; all · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| documents.document | 3 · 0 · 0 | 3 · 0 · 0 |
| documents.folder | 15 · 0 · 0 | 15 · 0 · 0 |
| documents.tag | 44 · 0 · 0 | 44 · 0 · 0 |
| documents.share | — | 2 · 0 · 0 |

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| DO-00 | Top menus | navbar | documented (labels) | — |
| DO-01 | Documents kanban + workspace panel + inspector | Documents | documented (+metrics) | DO-01-documents-kanban |
| DO-02 | Documents list | switcher | documented | DO-02-documents-list |
| DO-10 | Espaces de travail list | Configuration | documented | DO-10-espaces-list |
| DO-11 | Workspace form (tabs Étiquettes · Droits d'accès · Description) | URL id | documented | DO-11-espace-form |
| DO-12 | New workspace — discarded ↺ | Nouveau | documented | DO-12-new-espace-form |
| DO-20 | Étiquettes (facets) list | Configuration | documented | DO-20-etiquettes-list |
| DO-21 | Actions du flux de travail list | Configuration › Actions | documented | DO-21-actions-list |
| DO-22 | Partager les liens list | Configuration › Partages & Emails | documented | DO-22-partages-list |
| DO-23 | Modèles de feuille de calcul (empty, facet Mes modèles) | Configuration | documented | DO-23-modeles-feuille-calcul-empty |
| DO-90 | Paramètres › Documents | Configuration › Paramètres | documented (labels) | DO-90-parametres |
| — | Types d'activités / Plans d'activité | Configuration | not captured: same lists as PR-51 / PR-52 (filtered on Documents) | — |
| — | Document preview / inspector with a selection, share dialog, request dialog | — | not opened (selection actions, share = write) | — |

---

## DO-00 Menus

Navbar: **Documents** · **Documents** (direct) · **Configuration ▾**: Paramètres · Espaces de travail · Étiquettes ·
Actions · Partages & Emails · Types d'activités · Plans d'activité · Modèles de feuille de calcul.

## DO-01 Documents kanban — `DO-01-documents-kanban.jpg` (+metrics)

- Control panel: split primary **Charger ▾** (greyed/disabled on *Tous*, with a black tooltip) · title **Documents**
  + gear (Connaissances · Feuille de calcul) · search · pager `1-3 / 3` · views Kanban · List · Activity.
- **Search panel** 220 wide: section 🗀 **ESPACE DE TRAVAIL**: Tous (active, teal-light bg) · Interne · Finance ·
  ▸ RH · Marketing · Produits · ▸ Projets · Recrutement · Feuille de calcul · 🗑 **Corbeille**; section 📄 **ATTACHÉ À**
  checkboxes "Pas attaché 2" · "Pas un fichier 1" (count right).
- **Card** 220×270 (m 8): thumbnail 140 high (document preview / video still) with a selection circle top-right; file
  name 15.4/500; URL documents show the link in teal under the name; tags as grey pills "Statut > Boîte de
  réception", "Modèles > Présentations"; bottom row: activity clock · ☆ · owner avatar.
- **Inspector** right, 320 wide, **dark** (bg `#3f3f3f`, text `#f2f2f2`): empty preview zone, then "Documents 3 /
  Taille 0.28 MB" table (top border `#4c4c4c`).
- **Search** — Filtres: Mes documents · Mes favoris · Mes activités | PDF/Document · Feuille de calcul · Image/Video ·
  URL | Bloqué · Demandé | Activités en retard · Activités du jour · Activités futures | custom. No Regrouper par
  section shown. Favoris.

## DO-02 List — `DO-02-documents-list.jpg`

Same panel + inspector. Columns: ☐ · **Document** · **Étiquettes** (pills, cut) · **Contact** · **Détenteur**
(avatar + name) · **Type** (Fichier / URL) · **Créé le** · toggle.

## DO-10 / DO-11 / DO-12 Espaces de travail

- **List** (pager `1-15 / 15`): ☐ · ⠿ · **Espace de travail** (full path "Projets / <name>") · **Actif** ·
  **Catégories d'étiquette** (pills) · **Groupes en écriture** · **Groupes de lecture** (pills, cut with …).
- **Form**: smart buttons in the control-panel centre **Actions N** (gears icon) · **Documents N**; gear Dupliquer ·
  Supprimer. Sheet: label **Nom** over a 33.6 name (+FR) · **Espace de travail parent ?**. Tabs **Étiquettes** (inline
  list ⠿ · Catégorie · Étiquettes pills · 🗑; *Ajouter une ligne*) · **Droits d'accès** (Accès en écriture: Groupes en
  écriture ? · Accès en lecture: Groupes de lecture ?) · **Description**.
- **New**: name placeholder "par ex. Finance", only smart button **Actions 0**, ☁ ↺; discarded ↺.

## DO-20 … DO-23 Configuration lists

| ID | Title | Columns | Rows | Notes |
|---|---|---|---|---|
| DO-20 | Étiquettes | Espace de travail · Catégorie · Étiquettes (pills) | 11 categories | e.g. Statut: Boîte de réception · À valider · Validé · Obsolète |
| DO-21 | Actions du flux de travail | ⠿ · Espace de travail associé · Nom du bouton d'action · Créé le | 21 | e.g. Envoyer à Juridique · Créer une tâche · Signature · Marquer comme brouillon · Créer une facture fournisseur · Valider · Désapprouver · Demander une validation · Déplacer vers la boîte de réception… |
| DO-22 | Partager les liens (no Nouveau) | Espace de travail · Nom · Type de partage · Autorise à · Créé par · Créé le (sorted ▾) · Statut (green pill **Live**) | 2 | |
| DO-23 | Modèles de feuille de calcul (no Nouveau) | Nom · Créé par · Créé le · Fichier de feuille de calcul | 0 | default facet **Mes modèles**; empty list without illustration |

## DO-90 Paramètres › Documents — `DO-90-parametres.jpg`

Block **Centralisation des fichiers**: Délai de suppression (jours) "Définir le délai de suppression des documents
dans la corbeille" [30] · Feuilles de calcul "Centralisez vos feuilles de calcul" — Espace de travail [select] → ·
Signer "Chaque modèle de document peut être configuré pour centraliser des documents signés dans un espace de travail
spécifique." → link **Aller aux Modèles de documents à signer** · ☐ Ressources humaines "Centraliser les documents de
vos employés (contrats, fiches de paie, etc.)" (étiquette par défaut) · ☐ Produit "Centraliser les fichiers joints aux
produits" · ☐ Comptabilité "Centraliser les fichiers et documents comptables" · ☐ Recrutement "Centraliser les
fichiers joints aux candidatures et aux postes".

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

## Trial run — `mosaid-test-2` (2026-11-18 11:05-11:12)

**Odoo 20.0+e** (`server_version 20.0+e`), FR, **dark mode** (cookie `color_scheme=dark`, a user preference that was
not changed). So the colours below are the DARK theme; sizes, radii, paddings and borders hold for light too.
Light colours: still from the 17.0 real-account notes above. Screens: `replica/screens/documents/DO-T*`.
ZZ-TEST data: `ZZ-TEST-note.txt` (53 B) and `ZZ-TEST-image.png` (147 B) uploaded to *Mon Drive*, tag **RH** put on the
note, both then moved to **Corbeille** (Odoo deletes them by itself on 2026-12-18).

| ID | Screen | Status | Screen file |
|---|---|---|---|
| DO-T01 | "Tous": folder cards (3 per row) + left tree | documented | DO-T01-tous-dossiers.jpg |
| DO-T02 | **Nouveau** dropdown: Charger · Demande · Lien · Feuilles de calcul · ── · Dossier; empty *Mon Drive* "Votre espace personnel" | documented | DO-T02 |
| DO-T03 | after upload: cards + selection bar `2 sélectionné(s) ×` · ⚙ Actions · Télécharger · Partager | documented | DO-T03 |
| DO-T04 | **inspector** (ⓘ "Info & étiquettes") with a selection | documented | DO-T04 |
| DO-T05 | **preview** (file viewer, left half) | documented | DO-T05 |
| DO-T06 | tags dropdown + tag chip | documented | DO-T06, DO-T06b |
| DO-T07 | folder tree expanded (Société ▸ Boîte de réception, Produits, …, Finance ▸, Juridique ▸) | documented | DO-T07 |
| DO-T08 | Actions menu: Mouvement · Dupliquer · ☆ Ajouter une étoile · Créer un raccourci · Copier les liens · ── · Feuille de calcul · Exporter · ── · 🗑 Corbeille | documented | DO-T08 |
| DO-T09 | dialog "Déplacer vers la corbeille" | documented | DO-T09 |
| DO-T10..12 | **Corbeille** list, selection, its Actions: Feuille de calcul · Exporter · ── · ↺ Restaurer · 🗑 Supprimer | documented | DO-T10..12 |
| — | **Upload dialog**: there is none in 20.0. *Charger* opens the OS file picker; the files appear straight away as cards, auto-selected, and the inspector shows them. No progress dialog was seen (files were tiny). | documented | — |

Measurements (`x,y WxH | size/weight/line | colour | …`, dark theme):
- Left tree `.o_search_panel` 0,109 220×523, p `4 0 48 16`. Row `header` 204×31, 14/400/21 `#d1d1d3`, r 6;
  **active** row 14/**500** `#fff` bg `#3e3f47`; open parent bg `#ffffff/0.08`. Child rows indented **16 px** (x 32,
  w 173) with a guide line on the left. Caret button 24×30, p `6 8`, colour `#b3b4b8/0.76`. Row step 32-33 px.
- Folder card `.o_kanban_record.o_folder_record` 325×58, bg `#2c2e35`, r 6, 13/400/19.5; gap 16 between cards.
- File card 330×180 (452×207 when the inspector is open): thumbnail ~139 px high, footer bar (bg `#20364b` when
  selected) with name 13/700, avatar + activity clock right. **Selected** = `outline 2.67px solid #0b4b47` (no border,
  no shadow). Tag chip on a card: 10/600, p `2.5 8.2`, bg `#38305c`, text `#d6d1fe`, b `#b0a2fd`, r 800 (pill).
- Selection pill `.o_selection_box .list-group-item.active` 152×32, p-left 16, **r 4px**, text + border `#1cbcb1`,
  bg `#3e3f47`, count `<b>` 14/700; × button 34×31 p `5 10` r 6. Then buttons (Actions; Télécharger|Partager group)
  32 high, p `5 10`, r 6 (group first `6 0 0 6`), b `#3e3f47`, bg `#2c2e35`, 14/500.
- **Inspector**: container `.o_document_chatter_container` 550×503 at x 714, m `4 16 16`, b `#3e3f47`, **r 12**,
  bg `#2c2e35`. Top `.o_documents_details_panel` p 16, bg `#3b4c52/0.50`, b-bottom `#3e3f47`. Name input
  18.2/400/27.3 (455×30), size "(53B)" right 14/400. Rows (two columns, 30 px apart): folder · owner · *Aucun contact* ·
  *Ajouter des tags...* · *Aucun modèle lié* (pink ring icon). Then the chatter: **Envoyer message** (primary 131×32) ·
  Note · Activité, search / 📎1 / followers icons right; log line "Document créé" + Créateur / Nom d'origine / Source.
- Inspector tag chip 12/500/14, p `3 9.8`, bg `#38305c`, `#d6d1fe`, r 800, × in `#1cbcb1`.
- **Preview** `.o-DocumentsFileViewer-main` covers the LEFT half (0,0 698×631), bg `#000/0.70`; header bar 698×46 bg
  `#2c2e35`: file name left, then ⚙ Actions · Télécharger · Partager · ×. Prev/next round buttons 40×40 bg `#b3b4b8`
  r 50 %, 16 px from the edge, vertically centred. Bottom toolbar pill 301×54, b `#4a4b53`, r 800: + · fit · − · rotate ·
  print · download (each 50×53, p 16). The right half keeps the inspector of the previewed file.
- Dropdown menu (Nouveau / Actions): bg `#3e3f47`, b `#56575e`, **r 12**, p 4, sh `0 8 16 #0000004d`; item 27 high,
  p `3 20`, r 8, 14/500; divider m `8 0`.
- Bin dialog: modal 460 wide, r 8; header p `24 24 12`, title 18.2/500; body p `12 24`; footer p 23.5, gap 8. Text
  "Les éléments déplacés dans la corbeille seront supprimés définitivement après 30 jours." Buttons
  **Déplacer vers la corbeille** (primary) · Ignorer. Chatter line after: "Ce fichier a été envoyé à la corbeille et sera
  supprimé à jamais le 2026-12-18". Empty inspector text: "Aucun document sélectionné".

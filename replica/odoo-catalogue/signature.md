# Signature — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/signature/` (git-ignored). Shared chrome: `00-global.md`. **No company data here.** ID prefix: **SG-**.
Models: `sign.template`, `sign.request`, `sign.item.role`, `sign.template.tag`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b (e-signature requests = list D) + README + brief extras (no request / sign).
Views by URL only. The existing template was **not** opened (opening a template launches the PDF field editor, which can
save positions).
**Never clicked:** **Charger un PDF & Signer** (Windows file picker, list D) — its split ▾ toggle was opened once and closed,
no item shown/chosen; **Essayez notre document type** (creates a demo template), card **Envoyer** / **Signer maintenant**,
★ favourites, search-panel status boxes, report **Imprimer**, settings **Acheter des crédits**, **Modifier les types de
champ**, **Modifier les valeurs de sélection**, every settings checkbox.

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| sign.template | 1 · 0 · 0 | 1 · 0 · 0 |
| sign.request | 0 · 0 · 0 | 0 · 0 · 0 |

**Content:** one template (hidden by the default *Mes favoris* facet), no request. 5 roles, 3 tags.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| SG-00 | Top menus | navbar | documented | — |
| SG-01 | Modèles kanban (Tableau de bord), empty over sample + search panel | Tableau de bord | documented (+metrics) | SG-01-modeles-kanban-empty |
| SG-02 | Modèles list | switcher | documented (labels) | — |
| SG-10 | Documents (requests) kanban, empty + STATUT panel | Documents › Tous les documents | documented | SG-10-documents-kanban-empty |
| SG-11 | En attente de ma signature | Documents | documented (labels) | — |
| SG-12 | Mes demandes | Documents | documented (labels) | — |
| SG-20 | Économies environnementales (6 tiles) | Rapports | documented | SG-20-economies-environnementales |
| SG-30 | Rôles list | Configuration | documented (labels) | — |
| SG-31 | Étiquettes list | Configuration | documented (labels) | — |
| SG-90 | Paramètres › Signature | Configuration › Paramètres | documented (labels) | — |
| — | Template form / field editor | — | not opened (editor may save; uploading = file picker) | — |
| — | Request form | — | not opened (no request exists; creating one = list D) | — |

---

## SG-00 Menus

Navbar: **Signature** · **Tableau de bord** (direct) · **Documents ▾** (Tous les documents · En attente de ma signature · Mes
demandes) · **Rapports ▾** (Économies environnementales) · **Configuration ▾** (Paramètres · Rôles · Étiquettes).

## SG-01 / SG-02 Modèles — `SG-01-modeles-kanban-empty.jpg` (+metrics)

Control panel: **split primary button** "Charger un PDF & Signer" (179 px, r 4 0 0 4) + ▾ toggle (29 px, r 0 4 4 0) · title
**Modèles** + gear; default facet **Mes favoris**; views Kanban\* · List. Left search panel 220 wide (white) with a single
"Tous" entry. Sample cards (498×119, two columns): ☆ + name, italic date, optional tag pill, bottom buttons **Envoyer** ·
**Signer maintenant** (grey), right counters ⧗ N · ✓ N + avatar.
Empty: **Pas encore de modèle** / "Vous êtes à un clic de l'automatisation de votre processus de signature !" / "Chargez un
fichier PDF pour créer votre premier modèle" / "- ou -" / primary **Essayez notre document type**.
List columns: Pièce jointe · Créé le · Eléments de signature · Partagé.
**Search** — Filtres: Mes modèles · Mes favoris | Ajouter un filtre personnalisé. Regrouper par: custom group select only (19
fields). Favoris: Enregistrer la recherche actuelle.

## SG-10 … SG-12 Documents — `SG-10-documents-kanban-empty.jpg`

Same split button; title **Documents**; default facet **Mes documents ou Mes demandes**; views Kanban\* · List · Activity.
Left panel **STATUT** (inbox icon, caps) with checkboxes Partagé · Envoyé · Entièrement signé · Refusée · Annulée · Expiré.
Sample cards REF000N (☆, date, tags, coloured left border). Empty: **Pas encore de documents** / "Vous êtes à un clic de
l'automatisation de votre processus de signature !" / "Chargez un fichier PDF ou utilisez un modèle existant pour vous
lancer."
**Search** — Filtres: Mes documents · Mes demandes · Mes favoris | Expire bientôt | En attente de ma signature · En attente
d'autres | Envoyé · Entièrement signé · Annulée | Archivé | Ajouter un filtre personnalisé. Regrouper par: Modèle · État |
custom group select (22 fields).
- *En attente de ma signature*: facet of the same name; empty **Rien à signer pour l'instant !** / "Vous trouverez tous les
  documents qui attendent votre signature ici."
- *Mes demandes*: no facet; empty **Rien pour l'instant !** / "Vous trouverez tous les documents auxquels vous avez
  participé, soit comme signataire, soit comme la personne qui a demandé la signature."

## SG-20 Économies environnementales — `SG-20-economies-environnementales.jpg`

Control panel: primary **Imprimer** + title "Économies environnementales en utilisant les Signatures électroniques" (no
search, no switcher). Body on `#f9fafb`: 3×2 grid of white tiles (~354×188, thin border), each a big line icon in muted
purple (circular arrows around leaf · drop · log · crossed cloud · bin · bolt) + title ~26 px (Économies de papier · Eau ·
Bois · Émissions de carbone · Déchets · Énergie) + value line ("0 feuilles de papier économisées", "0.0 L d'eau
économisés", "0.0 kg de bois économisés", "0.0 kg d'émissions de carbone réduites", "0.0 kg de déchets évités", "0.0 kWh
d'énergie économisée" — decimal point, not comma). A teal source link under the grid.

## SG-30 / SG-31 Configuration lists

| ID | Title | Columns | Records |
|---|---|---|---|
| SG-30 | Rôle d'élément de signature (menu "Rôles") | Nom du rôle · Étape d'authentification supplémentaire · Changement autorisé · Couleur | 5: Client · Société · Employé · Standard · Responsable RH |
| SG-31 | Étiquettes | Nom de l'étiquette · Couleur | 3: NDA · RH · Ventes |

## SG-90 Paramètres › Signature

Block **Paramètres de signature**: Conditions générales par défaut "Afficher les conditions générales standards sur les
demandes de signature" · S'identifier avec itsme® "Autoriser les signataires à s'identifier avec itsme® (disponible en
Belgique et aux Pays-Bas)." (+ Acheter des crédits) · Gérer les accès aux modèles "Autoriser les utilisateurs à définir les
utilisateurs ou les groupes qui ont accès au modèle." · Authentifier par SMS "Envoyer des codes uniques par SMS pour
identifier les signataires lorsqu'ils signent un document." (+ Acheter des crédits) · Types de champ "Configurez les types de
champ qui peuvent être utilisés pour signer des documents (placeholder, saisie automatique,...) et les valeurs des champs de
sélection dans les documents pouvant être signés." (links Modifier les types de champ · Modifier les valeurs de sélection).

# Connaissances — screen catalogue

Odoo 17.0+e (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631** (see README). Screens + metrics in
`replica/screens/connaissances/` (git-ignored — article titles carry staff first names). Shared chrome: `00-global.md`.
**No company data here.** ID prefix: **KN-**. Models: `knowledge.article`, `knowledge.article.member`,
`knowledge.article.favorite`.
Rules followed: BUTTONS-PROTOCOL §1 + §1.3b + README. Home opened by menu URL (it redirects to the user's own welcome
article, form view, editor live). Nothing typed: the article body is an always-editable editor, so no click inside it.
The save indicator read "Tous les changements sont enregistrés" before and after. Template picker opened and closed with
**Ignorer**.
**Never clicked:** topbar **Nouveau** (creates an article at once), **Partager** (share/invite), ★ favourite toggle,
chatter, historique, ⋮ *Plus d'actions*, *Ajouter une couverture*, the emoji icon, the article body / checkboxes,
sidebar rows (would only navigate, but each other article is staff-personal), sidebar "+" buttons, **Charger le modèle**,
**Ouvrir la corbeille** (= the *Dans la corbeille* filter, listed below), list ☆ stars.

## Incidents: none

**Counts** (`search_count`; all incl. archived · created today · written today), before → after:

| Model | Before | After |
|---|---|---|
| knowledge.article | 45 · 0 · 0 | 45 · 0 · 0 |
| knowledge.article.member | 10 · 0 · 0 | 10 · 0 · 0 |
| knowledge.article.favorite | 3 · 0 · 0 | 3 · 0 · 0 |

**Content:** 14 top-level articles visible (welcome pages per user + Odoo's demo "HR FAQ", "Sales & Marketing"…); the
user's sidebar shows 1 favourite, an empty *Espace de travail* and 1 private article.

## Checklist

| ID | Screen / state | Menu path | Status | Screens (+metrics) |
|---|---|---|---|---|
| KN-00 | Top menus | navbar | documented | — |
| KN-01 | Accueil = article page (sidebar + topbar + editor) | Accueil | documented (+metrics) | KN-01-accueil-article |
| KN-02 | *Sélectionnez un modèle* dialog — Ignorer | sidebar › Parcourir les modèles | documented | KN-02-modeles-dialog |
| KN-10 | Articles list | Rechercher | documented | KN-10-articles-list |
| KN-11 | Articles kanban | switcher | documented (labels) | — |
| — | New article | topbar Nouveau | not opened (creates the record on click) | — |
| — | Corbeille | sidebar | not captured: same list with filter *Dans la corbeille* | — |
| — | Settings | — | none: Connaissances has no settings menu | — |

---

## KN-00 Menus

Navbar: **Connaissances** · **Accueil** (direct) · **Rechercher** (direct). No Configuration menu.

## KN-01 Article page — `KN-01-accueil-article.jpg` (+metrics)

No control panel. **Left sidebar** 300 wide, white, right border: search field "Rechercher dans un article..." with 🔍;
section titles 16.8/500 `#111827` **Favoris** · **Espace de travail** (empty text, italic muted: "Il n'y a aucun article dans
votre espace de travail.") · **Privé**; article rows 29 tall (emoji + name), the open article highlighted light blue;
bottom links 🖼 **Parcourir les modèles** · 🗑 **Ouvrir la corbeille**.
**Topbar** (two rows): breadcrumb-like emoji + article name + save cloud icon (tooltip "Tous les changements sont
enregistrés"); right: ⊕ **Nouveau** · ⇪ **Partager** · ★ (yellow, *Supprimer des favoris*) · 💬 chatter · ⟲ historique · ⋮.
Hidden on hover: *Ajouter une couverture*.
**Body**: big emoji icon (~80 px), h1 33.6/500, paragraphs 14/400 `#374151`, h2 with a bottom rule, checklists; column 718
wide starting at x 407 (editor padding 0 64 … 32).

## KN-02 Sélectionnez un modèle — `KN-02-modeles-dialog.jpg`

Wide modal (≈1220): title **Sélectionnez un modèle** + ×. Left list (scroll) grouped by muted headers: *Sales & Marketing*
(Guide des ventes) · *Organisation de la société* (FAQ RH · Newsletter de la société · Post mortem) · *Productivité*
(Minutes de la réunion · Organisateur personnel · Liste to-do partagée) · *Ventes* (Catalogue des tiny houses · Gestion des
comptes) · *Marketing* (Brand Assets · Personnages clients · Brief de marketing) · *Gestion des produits* (Calendrier des
sprints. · Spécification du logiciel · Notes de version); selected row light blue. Right: live preview of the template
(emoji, h1, intro, sections). Footer: primary **Charger le modèle** · link-style **IGNORER** (uppercase; used to close).

## KN-10 / KN-11 Articles (Rechercher) — `KN-10-articles-list.jpg`

Title "Articles" + gear; no Nouveau; default facet **Articles**; pager `1-14 / 14`; views List\* · Kanban. Columns ☐ · **Nom**
(emoji + name) · ☆/★ favourite · **Article parent** · **Créé par** (avatar + name) · **Créé le** (dd/mm/yyyy hh:mm:ss) ·
optional toggle. Kanban: one card per article (emoji + name).
**Search** — Filtres: Articles · Éléments d'article | Favoris | Espace de travail · Partagé · Privé | Dans la corbeille |
Ajouter un filtre personnalisé. Regrouper par: Section · Article de menu | Propriétés ▸ | custom group select (31 fields).
Favoris: Enregistrer la recherche actuelle.

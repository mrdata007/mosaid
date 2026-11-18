# Ventes (Sales) — screen catalogue (pilot)

Odoo 17.0 Enterprise (FR), account `mon-atelier1`. Frame: CSS viewport **1280 × 631/575** (window 1440×900 at
150 % Windows scaling — see README). Screens in `replica/screens/ventes/` (git-ignored). Shared chrome
(navbar, systray, control panel, search, pager, view switcher, list/kanban/calendar/pivot/graph/activity
anatomy, dialogs) is in `00-global.md` — this file only lists what is specific to each Ventes screen.
Shorthand: `x,y WxH | size/weight/line-height | colour | bg | p | m | b | r`.

Note: a purple drop-shaped floating icon appears on several screenshots near the centre — it is not part of
the Odoo page layout (overlay from an add-on / the browser); ignore it when copying.

## Checklist

| ID | Screen / state | Menu path | Status | Screens |
|---|---|---|---|---|
| V-00 | Top menus (5 dropdowns) | navbar | documented | V-00-menu-*.jpg |
| V-01 | Devis — list | Commandes › Devis | documented (+ metrics json) | V-01-devis-list, G-02-list-chrome-1280 |
| V-01-search | Search dropdown, date options, custom filter dialog, save favourite | idem | documented | V-01-search-*, V-01-dialog-custom-filter |
| V-01-optcols | Optional columns | idem | documented | V-01-optional-columns |
| V-01-select | Selection bar, Imprimer, Actions, select-all | idem | documented | V-01-selection-bar, V-01-actions-menu(-open), V-01-select-all-page |
| V-01-group | Grouped by Vendeur | idem | documented | V-01-group-by-vendeur |
| V-01-gear | Gear (Actions) menu | idem | documented | V-01-gear-menu |
| V-01-kanban | Devis — kanban | idem | documented | V-01-devis-kanban(-half) |
| V-01-calendar | Devis — calendar | idem | documented | V-01-devis-calendar |
| V-01-pivot | Devis — pivot (+ Mesures, header group-by) | idem | documented | V-01-devis-pivot |
| V-01-graph | Devis — graph | idem | documented | V-01-devis-graph |
| V-01-activity | Devis — activity (empty) | idem | documented | V-01-devis-activity(-empty-half) |
| V-03 | Order form — state "Bon de commande" (to invoice) | click a row | documented (+ metrics json) | V-03-form-confirmed-top, -lines-totals, -tab-autres-informations |
| V-03-devis | Order form — state "Devis" | idem | documented | V-03-form-devis-state, V-03-form-tab-produits-optionnels |
| V-03-invoiced | Order form — fully invoiced (2 smart buttons) | Commandes › Commandes › row | documented | V-05-form-order-invoiced |
| V-03-gear | Record gear menu | form | documented | V-03-form-gear-menu |
| V-03-chatter | Chatter: Envoyer un message / Note / Activités / followers | form | documented | V-03-form-chatter, V-03-chatter-*, V-03-dialog-planifier-activite |
| V-03-email | "Envoyer par email" wizard (+ stacked partner dialog) | form | documented (closed, nothing sent) | V-03-dialog-envoyer-par-email, V-03-dialog-stacked-partner-edit |
| V-03-loading | Buttons disabled while an action loads + "En cours de chargement…" | form | documented | V-03-buttons-disabled-while-loading, G-16-loading-indicator |
| V-04 | New quotation form (discarded) | Nouveau | documented | V-04-form-new-devis |
| V-05 | Commandes (Bons de commandes) — list | Commandes › Commandes | documented | V-05-commandes-list |
| V-06 | Équipes commerciales — dashboard kanban + card menu | Commandes › Équipes commerciales | documented | V-06-equipes-* |
| V-07 | Clients — kanban / list | Commandes › Clients | documented (partner form → Contacts app file) | V-07-clients-kanban |

| V-03-cancelled | Order form — "Annulé" state | Devis › cancelled row | documented | V-03-form-cancelled-state |
| V-01-actpop | Activity popover on a list row; cancelled row (muted) | Devis list | documented | V-01-activity-popover-and-cancelled-row |
| V-08 | Commandes à facturer — list | À facturer › Commandes à facturer | documented | V-08-commandes-a-facturer-list |
| V-09 | Ventes incitatives — empty state | À facturer › Commandes faisant l'objet… | documented (+ metrics) | V-09-vente-incitative-empty-state |
| V-10 | Produits — kanban / list | Produits › Produits | documented | V-10-produits-kanban, V-10-produits-list |
| V-11 | Product form (5 tabs, smart buttons, Plus menu) | Produits › row | documented | V-11-produit-form, V-11-produit-form-plus-menu |
| V-12 | Variantes de produit — list | Produits › Variantes de produit | documented | V-12-variantes-list |
| V-13 | Analyse des ventes — graph / pivot / list | Analyse › Ventes | documented | V-13-analyse-ventes-* |
| V-14 | Analyse des ventes par vendeurs | Analyse › Vendeurs | documented | V-14-analyse-vendeurs-graph |
| V-15 | Analyse des produits de la vente (pie) | Analyse › Produits | documented | V-15-analyse-produits-pie |
| V-16 | Analyse des ventes par clients | Analyse › Clients | documented | V-16-analyse-clients-graph |
| V-20 | Paramètres (Ventes block) | Configuration › Paramètres | documented (+ metrics; nothing toggled) | V-20-parametres |
| V-21 | Équipes commerciales — config list | Configuration › Équipes commerciales | documented | V-21-config-equipes-list |
| V-22 | Modes d'expédition | Configuration › Modes d'expédition | documented | V-22-modes-expedition-list |
| V-23 | Étiquettes (inline-editable list) | Configuration › Étiquettes | documented | V-23-etiquettes-list |
| V-24 | Attributs (empty, no help) | Configuration › Attributs | documented | V-24-attributs-empty |
| V-25 | Catégories de produits | Configuration › Catégories de produits | documented | V-25-categories-produits-list |
| V-26 | Fournisseurs de paiement — kanban | Configuration › Fournisseurs de paiement | documented (no Installer click) | V-26-fournisseurs-paiement-kanban |
| V-27 | Modes de paiement ("Icônes de paiement") — empty | Configuration › Modes de paiement | documented | V-27-modes-paiement-empty |
| V-28 | Catégories d'unités de mesure | Configuration › Catégories d'unités de mesure | documented | V-28-categories-udm-list |
| V-29 | Plans d'activité ("Plans de la commande") — empty | Configuration › Plans d'activité | documented | V-29-plans-activite-empty |
| V-M | Phone width (390) list + form | — | **not opened**: Chrome window is maximised on a 1280×800 CSS screen; resize_window had no effect (viewport stayed 1280×575). Needs Chrome un-maximised or DevTools device mode. | — |
| — | Record forms of: équipe, mode d'expédition, étiquette, catégorie, fournisseur de paiement, UdM category, variant | config lists | **not opened** (time; same form anatomy as V-11 — second pass) | — |
| — | Aperçu (portal preview), Créer une facture wizard, Envoyer la facture PRO FORMA, Imprimer les étiquettes, Réapprovisionner | form buttons | **not opened**: Aperçu belongs to journey J12; the others can create records — open only with Ali | — |
| — | Confirmer, Annuler, Mettre en devis, Installer, star (favori), colour swatches, objective inline edit, Mode sombre, Studio, Présences "Arrivée", upgrade badge, softphone, attachments clip | — | **not clicked** (would change data/settings or open a file picker) | — |

Metrics JSON written (`replica/screens/ventes/<ID>.metrics.json`): V-01-devis-list, V-01-devis-kanban,
V-01-devis-calendar, V-01-devis-pivot, V-01-devis-graph, V-01-devis-activity, V-03-form-confirmed,
V-06-equipes-kanban, V-09-vente-incitative-empty-state, V-20-parametres, G-01-home-grid. Other screens
reuse those anatomies (00-global) — no separate JSON yet.

---

## V-00 Top menus

Navbar sections (left → right): **Commandes** · **À facturer** · **Produits** · **Analyse** · **Configuration**.
Dropdown anatomy: `00-global.md` › G-07.

| Menu | Items (exact order; `#` = section header, `↳` = indented item p-left 32px) |
|---|---|
| Commandes | Devis · Commandes · Équipes commerciales · Clients |
| À facturer | Commandes à facturer · Commandes faisant l'objet d'une vente incitative |
| Produits | Produits · Variantes de produit |
| Analyse | Ventes · Vendeurs · Produits · Clients |
| Configuration | Paramètres · Équipes commerciales · `#`Bons de commandes · ↳Modes d'expédition · ↳Étiquettes · `#`Produits · ↳Attributs · ↳Catégories de produits · `#`Paiements en ligne · ↳Fournisseurs de paiement · ↳Modes de paiement · `#`Unités de mesure · ↳Catégories d'unités de mesure · Plans d'activité |

Configuration dropdown: 256×403 at x 428 (scrolls; last item "Plans d'activité" below the fold).

---

## V-01 Devis — list (default view of the app)

Path: Ventes (app tile) → lands here (= Commandes › Devis). URL `#action=302&model=sale.order&view_type=list`.
Screens: `V-01-devis-list.jpg`, `G-02-list-chrome-1280.jpg`. Metrics: `V-01-devis-list.metrics.json`.

Regions top → bottom:
1. Navbar (G-02).
2. Control panel: **Nouveau** (primary) · breadcrumb **Devis** · gear. Search with facet **Mes devis**
   (filter, purple label). Pager **1-80 / 308**. View switcher: List (active) · Kanban · Calendar ·
   Tableau croisé dynamique · Graphique · Activity.
3. List. Columns (width at 1280): ☐ 41 · **Numéro** 73 · **Date de création** 136 · **Client** 517 (flex) ·
   **Vendeur** 150 · **Activités** 63 · **Total** 122 (right) · **Statut** 131 · optional-columns toggle 32.
   - Numéro: 14/**500**.  Date: `16/11/2026 16:31:…` (ellipsis).  Vendeur: 26px letter avatar + name (ellipsis).
   - Activités: clock icon button (grey = none).
   - Total: right, 14/500; colour `#0180a5` (text-info) on orders with status Bon de commande, `#374151` on
     Devis rows; format `1 234,00 DH` (space thousands, comma decimals, " DH").
   - Statut badges (pill 12/500, white text): **Devis** `#17a2b8` · **Bon de commande** `#28a745` ·
     **Annulé** `#d8dadd` (text dark). (Also exist in Odoo: Devis envoyé — not seen in this page.)
4. Footer row: sum under Total (14/500 `#111827`).
5. Horizontal scrollbar.

Row: 41 tall; header 40 tall. Clicking a row opens the form (V-03); the URL keeps the list's 80-record
window for the form pager ("1 / 80").

### V-01-search Search dropdown — `V-01-search-dropdown.jpg`, `V-01-search-date-expanded.jpg`, `V-01-search-favoris-save.jpg`

- **Filtres**: ✓Mes devis — Devis · Bons de commandes — Date de création ▸ (months "novembre / octobre /
  septembre", "T4 T3 T2 T1", "2026 2025 2024") — Ajouter un filtre personnalisé.
- **Regrouper par**: Vendeur · Client · Date de la commande ▸ — select **Ajouter un groupe personnalisé**
  with 50 fields: Adresse de facturation, Adresse de livraison, Campagne, Client, Compte analytique,
  Conditions de paiement, Créé par, Date de création, Date de la commande, Date de livraison, Date effective,
  Devise, Document d'origine, Emplacement associé à l'incoterm, Entrepôt, Expiration, Groupe
  d'approvisionnement, Incoterm, Jeton de sécurité, Journal de facturation, Les frais de livraison doivent
  être recalculés, Liste de prix, Message de livraison, Mis à jour le, Mis à jour par, Mode de livraison,
  Modèle de devis, Médium, Opportunité, Paiement en ligne, Politique d'expédition, Position fiscale, Projet,
  Réf. paiement, Référence client, Référence de commande, Réussite de l'évaluation de livraison, Signature en
  ligne, Signé le, Signé par, Société, Source, Statut, Statut de la facture, Statut de livraison,
  Transactions, Vendeur, Verrouillé, Équipe commerciale, Étiquettes.
- **Favoris**: Enregistrer la recherche actuelle ▸ (name input pre-filled "Devis", ☐ Filtre par défaut,
  ☐ Partagé, **Enregistrer** — not clicked).
- Dropdown box: 625×249 at x 221 (anatomy G-10).
- Custom filter dialog: G-13 (`V-01-dialog-custom-filter.jpg`), default rule "Vendeur est dans …".

### V-01-optcols Optional columns — `V-01-optional-columns.jpg`

Dropdown 275 wide at right (x 982), checkboxes: ☑ Date de création · ☐ Date de livraison · ☐ Date prévue ·
☑ Vendeur · ☑ Activités · ☐ Équipe commerciale · ☐ Montant hors taxes · ☐ Taxes · ☑ Total · ☐ Étiquettes ·
☐ Entrepôt · ☑ Statut · ☐ Statut de la facture · ☐ Référence client · ☐ Expiration — divider —
**Ajouter un champ personnalisé** (Studio).

### V-01-select Selection mode — `V-01-selection-bar.jpg`, `V-01-actions-menu-open.jpg`, `V-01-select-all-page.jpg`

Ticking a row replaces the search bar by: **[1 sélectionné(s) ×]** (teal-light box 149×32; × clears) ·
**Créer des factures** (secondary) · **Imprimer** (printer icon, dropdown) · **Actions** (gear icon, dropdown).
Selected row bg `#d1ecf1`. Header checkbox ticks the page: box shows **80 sélectionné(s)** + teal button
**→ Tout sélectionner 308** (two lines) + ×.
- Imprimer menu (as read): Devis / Commande · Facture pro forma · Feuilles de temps · Bon de commande Rapport
  (labels read from DOM; one entry may be split — check on screenshot).
- Actions menu: Exporter (icon) · Dupliquer (icon) · Supprimer (icon) — Saisie des revenus courus ·
  Annuler les devis · Créer les factures · Marquer le devis comme Envoyé. (Nothing clicked.)

### V-01-group Grouped — `V-01-group-by-vendeur.jpg`

Facet "Vendeur" with teal layers label. Group row: ▸ **<Vendeur> (N)**, sum right in Total column;
pager becomes **1-1 / 1**; header still shown; grand total under.

### V-01-gear — `V-01-gear-menu.jpg`
Importer des enregistrements · Tout exporter — Connaissances ▸ — Feuille de calcul ▸ (G-09).

### V-01-kanban — `V-01-devis-kanban.jpg`
3 columns of 400×77 cards (G-16). Card: line 1 client name (15.4/500) left + total right (14/700);
line 2 muted "S00974 16/11/2026 16:31:42" + activity clock (teal); badge status bottom-right (10.5px pill:
"Bon de commande" green, "Devis" `#17a2b8`). No grouping columns (not a stage kanban).

### V-01-calendar — `V-01-devis-calendar.jpg`
G-17. Month view of quotations by order date; "Nouveau" hidden; no records visible in Nov 2026 on "Mes devis".

### V-01-pivot — `V-01-devis-pivot.jpg`
G-18. Rows: Total ▸ months "juin 2024 … " (Date de la commande: Mois); column: Total; measure: Total.
Clicking a header opens a group-by menu: Vendeur · Client · Date de la commande — select of all fields.

### V-01-graph — `V-01-devis-graph.jpg`
G-19. Bar chart, x = Client, measure Total.

### V-01-activity — `V-01-devis-activity.jpg`
G-20. Activity types as columns: Email · Appeler · Réunion · Vente incitative de la commande · À faire ·
Rappel · Télécharger un document · Demander une signature · Approuver. Link "+ Planifier une activité"
(opens a record picker — not opened).

---

## V-03 Order form — "Bon de commande" state, to invoice

Path: Commandes › Devis › click a confirmed row. Screens: `V-03-form-confirmed-top.jpg`,
`V-03-form-confirmed-lines-totals.jpg`, `V-03-form-tab-autres-informations.jpg`, `V-03-form-chatter.jpg`.
Metrics: `V-03-form-confirmed.metrics.json`. Form is always in edit mode (Odoo 17: no "Modifier" button).

Regions top → bottom:
1. **Control panel**: **Nouveau** (outline-primary: transparent bg, text+border `#714b67`) · breadcrumb
   2 lines: parent **Devis** (13/500 teal link) over **S00974** (14/400) + gear · (hidden until dirty: save
   ☁ and discard ↺ icons, 26×18). Centre: smart button **Livraison 1** (105×33, truck icon, 1px
   `#d8dadd` border, r 4px; label 12/400, count 12/500 `#714b67`). Right: bookmark/Knowledge icon,
   record pager **1 / 80** ‹ ›.
2. **Statusbar row** (y 113, h 32, m-bottom 8): left action buttons, right status arrows.
   - Buttons: **Créer une facture** (primary) · **Envoyer la facture PRO FORMA** · **Envoyer par email** ·
     **Aperçu** · **Annuler** (all secondary grey). None clicked except the email wizard (V-03-email).
   - Status chevrons: **Devis** › **Envoyé** › **Bon de commande** (current: bg `#e6f2f3`, border
     `#017e84`, text `#111827`, p 5px 16px 5px 21px, last one r 0 4px 4px 0; others grey `#e7e9ed`).
3. **Sheet** (white, x 16, w 1233, p 24px, 1px border, r 4px) on grey page (`.o_form_sheet_bg` p 8px 16px 0).
   - Title **S00974** h1 33.6px / 500 / 40.32, `#111827`.
   - Two-column group (labels col ≈160px, values; second group starts x 648):
     | Label | Widget | Notes |
     |---|---|---|
     | Client | partner many2one with address block (name link teal + address lines + " – ICE") | required; read-only once confirmed (label weight still 500) |
     | Adresse de facturation | many2one | required, editable |
     | Adresse de livraison | many2one | required, editable |
     | Date de la commande ? | datetime | required, read-only here; "?" = help tooltip (teal superscript) |
     | Conditions de paiement | many2one | editable |
   - Labels: 14/500 `#111827`, m-bottom 5px. Inputs: 14/400, p 1px 10px 1px 0, bottom border transparent
     at rest, **teal `#017e84` bottom border on focus**.
4. **Notebook** tabs (h 38, p 8px 16px, 1px `#d8dadd` border; active tab white with bottom border white,
   text `#111827`; inactive `#374151`): **Lignes de la commande** · **Autres informations**
   (in Devis state also **Produits optionnels** between them). Up/down arrows at far right (row move).
5. **Lines editable list** (section_and_note_one2many). Columns (width): drag-handle 34 · **Produit** 126 ·
   **Description** 96 · **Quantité** 94 · **Livré** 94 · (25 blank) · **Facturé** 94 · **UdM** 53 ·
   **Qté de conditionnements** 126 · **Conditionnement** 126 · **Prix unitaire** 99 · **Taxes** 126 ·
   **Hors taxes** 106 · optional-cols toggle 33. Row cells p 8px 4.8px, white; quantities in teal
   `#017e84` 500 (clickable/qty widgets); product name teal link with tooltip on hover (full name, dark
   tooltip); Taxes = tag pill (13/400, text `#3c3c3c`, bg `#e6dddd`, r 800px) e.g. "TVA 20% VENTES";
   trash icon at row end. Under rows: links **Ajouter un produit** · **Ajouter une section** ·
   **Ajouter une note** · **Catalogue** (teal).
6. **Footer of sheet**: left "Conditions générales : <link>" (html note field); right button
   **Ajouter l'expédition** (secondary) above the totals block: **Montant hors taxes:** (500) value ·
   **TVA 20%:** value · **Total:** value (large ~19px / 700). Right-aligned, labels right-aligned.
7. **Chatter** (below the sheet at this width), see V-03-chatter.

### Autres informations tab — `V-03-form-tab-autres-informations.jpg`
Four groups with separators (13px / 700, uppercase, `#374151`, 1px `#e6e6e6` underline via shadow,
m 24px 0 16px):
- **VENTES**: Vendeur (many2one with avatar) · Équipe commerciale (many2one) · Signature en ligne ? (checkbox,
  ro) · Paiement en ligne ? (checkbox, ro) · Référence client (char) · Étiquettes (many2many tags).
- **FACTURATION**: Position fiscale ? (many2one) · Compte analytique (many2one).
- **LIVRAISON**: Entrepôt · Incoterm ? (many2one) · Emplacement associé à l'incoterm (char) · Politique
  d'expédition ? (selection, required, ro here) · Poids d'expédition (float, ro) · Date de livraison ?
  (datetime) · Date effective ? (datetime, ro) · Statut de livraison (selection, ro).
- **SUIVI**: Document d'origine ? (char) · Opportunité (many2one) · Campagne ? · Médium ? · Source ? (many2one).

### V-03-devis Quote in "Devis" state — `V-03-form-devis-state.jpg`, `V-03-form-tab-produits-optionnels.jpg`
- Buttons: **Envoyer par email** (primary) · **Envoyer la facture PRO FORMA** (primary) · **Confirmer** ·
  **Aperçu** · **Annuler**. Status: **Devis** current.
- No smart buttons; pager "1 / 1" (opened by URL).
- Right group shows **Expiration** (date) instead of "Date de la commande"; Client editable.
- Tabs: Lignes de la commande · **Produits optionnels** · Autres informations. Produits optionnels list:
  Produit · Description · Quantité · UdM · Prix unitaire (+ 2 icon columns) and link **Ajouter un produit**.

### V-03-invoiced Fully invoiced order — `V-05-form-order-invoiced.jpg`
Buttons: **Envoyer par email** · **Aperçu** · **Annuler** (all grey — no primary). Smart buttons:
**Livraison 1** · **Factures 1** (pencil-on-paper icon). Status "Bon de commande".

### V-03-gear Record gear menu — `V-03-form-gear-menu.jpg`
Imprimer ▸ — Dupliquer (icon) · Supprimer (icon) — Saisie des revenus courus · Générer un lien de paiement ·
Marquer le devis comme Envoyé · Partager. Tooltip "Actions".

### V-03-chatter Chatter — `V-03-form-chatter.jpg`, `V-03-chatter-send-message.jpg`, `V-03-chatter-note.jpg`, `V-03-chatter-followers.jpg`, `V-03-dialog-planifier-activite.jpg`
- Top bar (h 48, p 0 16px): **Envoyer un message** (primary, 151×32) · **Note** (secondary) · **WhatsApp**
  (secondary) · **Activités** (secondary). Right: search icon (Rechercher des messages) · paperclip
  (attachments — not clicked, opens file picker) · followers icon with count "2" (Afficher les abonnés) ·
  **Abonné(e)** (green text; on hover "Désabonner").
- Clicking **Envoyer un message**: that button turns outline (white bg, purple border/text); composer
  opens: "À : <client> ▾" line, avatar 36px + textarea (placeholder **Envoyer un message aux abonnés...**,
  p 10px 16px, r 6px), icons Emojis · Joindre des fichiers, expand icon (Éditeur avancé) right, button
  **Envoyer** (primary, faded/disabled while empty). Click again → closes.
- **Note**: button becomes light-primary (bg `#f1edf0`, border+text `#714b67`); placeholder
  **Enregistrer une note interne...**; button **Publier**.
- **Activités**: dialog **Planifier une activité**: Type d'activité (select, default "À faire") · Résumé
  (placeholder "par ex. Proposition d'examen") · Date d'échéance (date, default +5 days) · Assigné à
  (many2one with avatar) · note html ("Enregistrer une note..."). Footer: **Planifier** (primary) ·
  **Planifier & Marquer comme fait** · **Fait & Planifier suivant** · **Annuler**. Closed with Annuler.
- Followers dropdown: **Ajouter des abonnés** then one row per follower (avatar, name teal, pencil
  "Modifier abonnement", × "Retirer cet abonné").
- Thread: date separator "16 novembre 2026" (centred 14/500 on a 1px line); messages p 4px 16px: avatar
  36px r 4px, **author** (500) + " - il y a 1 jour" (muted), body; tracking lines "• Devis → Bon de commande
  (Statut)" with teal new value and italic field name.

### V-03-email "Envoyer par email" wizard — `V-03-dialog-envoyer-par-email.jpg`, `V-03-dialog-stacked-partner-edit.jpg`
- Clicking the button disables all statusbar buttons (faded) and shows bottom-right toast
  **En cours de chargement…** (purple bg, white text) — `V-03-buttons-disabled-while-loading.jpg`.
- Because the customer has no e-mail, a **second dialog stacks on top**: **Modifier : <client>**: name big,
  fields Email · Téléphone · Mobile, photo placeholder (camera +) right; buttons **Enregistrer & Fermer** ·
  **Enregistrer & Créer** · **Ignorer**. Closed with Ignorer.
- Composer dialog (980 wide, title shows the product name "Odoo" → replace by Mosaid): **Destinataires**
  ("Abonnés au document et" + many2many tags input "Ajouter des contacts à prévenir..."), **Sujet**,
  html body (template text), attachment card (PDF icon, "Devis - S00965.pdf", "PDF", green ✓),
  **Charger le modèle** (many2one). Footer: **Envoyer** (primary) · **Ignorer** · **☁ Enregistrer le modèle**.
  Closed with X — nothing sent.

## V-04 New quotation (discarded) — `V-04-form-new-devis.jpg`
- Control panel: **Nouveau** primary (filled again), breadcrumb **Devis / Nouveau** + gear + ☁ (Enregistrer
  manuellement) + ↺ (Ignorer les changements) visible. No pager.
- Buttons: **Envoyer par email** (P) · **Envoyer la facture PRO FORMA** (P) · **Confirmer** · **Aperçu**.
  Status: Devis.
- Title **Nouveau**. Client* focused (teal underline, placeholder **Tapez pour trouver un client...**,
  dropdown caret teal at right). Adresse de facturation*, Adresse de livraison* (empty), Expiration,
  Conditions de paiement. Tabs as V-03-devis. No asterisk on required fields (all labels look the same,
  14/500); empty required fields turn red only on save (not tested).
- Discarded with ↺; back to list, count unchanged (308).

## V-05 Commandes — `V-05-commandes-list.jpg`
Breadcrumb **Bons de commandes**; no default facet; pager 1-80 / 610. Columns: Numéro · **Date de la
commande** · Client · Vendeur · Activités · Total · **Statut de la facture** (badges: **À facturer**
`#17a2b8`, **Entièrement facturé** `#28a745`; others in Odoo: "Rien à facturer", "Vente incitative").
Search: Filtres = Mes commandes — À facturer · A faire l'objet d'une vente incitative — Date de la commande ▸
— Ajouter un filtre personnalisé; Regrouper par = Vendeur · Client · Date de la commande — select (50).
Same views as V-01. Search box focused shows teal border.

## V-06 Équipes commerciales — `V-06-equipes-kanban.jpg`, `V-06-equipes-card-menu.jpg`
Dashboard kanban (no Nouveau, no view switcher; pager 1-3 / 3). Search: Filtres = Archivé; Regrouper par =
Chef d'équipe; Favoris.
Card 405×281, white, p 8px 16px, 1px border; title (team name, 500) + optional e-mail line (envelope
icon); ⋮ menu top-right (37×39); big primary button **Analyse des ventes** (103×53, two lines); right:
teal links "N Devis", "N Commandes à fac…" with amount right; bar chart (5 weeks: "19-25 oct." …
"16-22 nov.", grey bars, current week teal-light); footer band grey `#e7e9ed`-ish with teal link
**Cliquez ici pour définir un objectif de facturation** (inline edit — not clicked).
⋮ menu: three columns **Vue** (Opportunités · Bons de commandes · Factures) · **Nouveau** (Opportunité) ·
**Analyse** (Opportunités · Ventes · Factures · Activités); bottom: 12 colour swatches (2 rows; first = no
colour) and **Configuration** link. (Colour not changed.)

## V-07 Clients — `V-07-clients-kanban.jpg`
Default facet **Factures clients**; pager 1-80 / 211; views Kanban (default) · List.
Kanban card 400×96: image fill-left 95×95 (placeholder building = company, person silhouette =
individual), title 15.4/500, tag pills (colour per tag, e.g. pink bg `#ff9ecc` text `#450c27`), city line,
bottom badges (teal 10.5px: "$ N" sales count, card icon N invoices), activity clock right.
List columns: Nom · Téléphone · Email · Vendeur · Activités · Ville · Pays.
Search: Filtres = Particuliers · Sociétés — ✓Factures clients · Factures fournisseurs — Archivé — custom;
Regrouper par = Vendeur · Société · Pays — Format EDI — select (66 fields).
The partner form belongs to the Contacts app catalogue.

### V-03-cancelled "Annulé" — `V-03-form-cancelled-state.jpg`
Buttons: **Envoyer la facture PRO FORMA** · **Aperçu** · **Mettre en devis** (all grey). Status shows 4
chevrons: Devis › Envoyé › Bon de commande › **Annulé** (current). Everything read-only: many2one values
become teal links; lines table loses drag handle, Livré/Facturé columns and trash; quantities plain grey.
Smart button Livraison 1 still shown. In lists, cancelled rows are muted grey text, badge **Annulé** grey.

### V-01-actpop Activity popover — `V-01-activity-popover-and-cancelled-row.jpg`
Click the clock in a row: popover 350×129 under the icon (13px text): muted italic line "Planifier des
activités pour vous aider à faire les choses." and full-width grey button **+ Planifier une activité**.
(When activities exist it lists them grouped by due state — not seen here.)

## V-08 Commandes à facturer — `V-08-commandes-a-facturer-list.jpg`
No Nouveau. Views order differs: List · Calendar · Graphique · Tableau croisé dynamique · Kanban · Activity.
Pager 1-80 / 316. Columns as V-05 (badge **À facturer** everywhere). Filtres: Mes commandes — custom;
Regrouper par: Vendeur · Client · Date de la commande — select (50).

## V-09 Empty state — `V-09-vente-incitative-empty-state.jpg` (+ metrics)
Breadcrumb "Commandes faisant l'objet d'une vente incitative". The list header stays; faded sample rows
(REF0001…) fill the background; centred help box 650 wide (white, r 20 %, white glow
`0 0 120px 100px #fff`, p 15px): illustration (document with smiling face on a purple circle —
`smiling_face.svg`), title **Aucune vente incitative à réaliser.** (20.1px / 700 `#111827`), body 16.1px /
400, two paragraphs ("Une commande fait l'objet d'une vente incitative lorsque les quantités livrées sont
supérieures aux quantités commandées et lorsque la politique de facturation est basée sur les quantités
commandées." / "Par exemple, si vous vendez des heures de services prépayées, Odoo vous recommande de
vendre des heures supplémentaires lorsque toutes les heures commandées ont été consommées." — replace
"Odoo" by Mosaid). Same pattern: V-27 (title + link "→ Configurer un fournisseur de paiement"),
V-29 ("Ajouter un nouveau plan").

## V-10 Produits — `V-10-produits-kanban.jpg`, `V-10-produits-list.jpg`
Default facet **Peut être vendu**; pager 1-80 / **10000+**; views Kanban (default) · List · Activity.
Kanban card 400×81: image 64×64 (placeholder picture icon), name 15.4/500, "Prix : 0,00 DH", star
(favourite, top-right, 18×21 — not clicked). List columns: ☆ · Nom du produit · Référence interne ·
Étiquettes de modèle de produit · Prix de vente · Coût · En stock · Prévu · Unité.
Filtres: Interventions · Produits — Disponible dans le PdV · ✓Peut être vendu · Peut être acheté · Peut
être inséré dans une note de frais — Favoris — Avertissements — Archivé — custom. Regrouper par: Type de
produit · Catégorie de produit · Catégorie de produit du PdV — select (44).

## V-11 Product form — `V-11-produit-form.jpg`, `V-11-produit-form-plus-menu.jpg`
- Control panel: Nouveau (outline) · breadcrumb Produits / <name> · gear; smart buttons: **Documents N** ·
  **Entrée : N / Sortie : N** (two-line, arrows icon) · **Nomenclature N** (flask) · **Stratégies de
  rangement** (shuffle) · **Plus ▾** (dropdown: Points qualité N · Vendu N Unités). Pager 1 / 80.
- Buttons: **Réapprovisionner** · **Imprimer les étiquettes** (grey; not clicked).
- Header: label **Nom du produit** (14/500) above; ☆ star + name as h1 (placeholder "par ex. Cheeseburger");
  language badge **FR** (teal, right); image placeholder ≈90×90 (camera +) at far right. Checkboxes:
  ☑ Peut être vendu · ☐ Peut être acheté · ☐ Peut être inséré dans une note de frais ?.
- Tabs: **Informations générales** · **Attributs & Variantes** · **Vente** · **Inventaire** · **Comptabilité**.
  - Informations générales: left — Product Type ? (selection, req; label untranslated in this build) ·
    Politique de facturation ? (selection, req) · two italic grey help texts · Unité de mesure ? (req) ·
    UdM achat ? (req); right — Prix de vente ? (monetary "DH0,00") · Taxes à la vente ? (tags with ×) ·
    Coût ? (monetary + "par Unités") · Catégorie de produit (req) · Référence interne · Code-barres ·
    Étiquettes de modèle de produit (tags); section **Notes internes** (html).
  - Attributs & Variantes: table Attribut | Valeurs.
  - Vente: **Ventes incitatives & croisées** (Produits optionnels ? tags) · **Point de vente** (Disponible
    dans le PdV ? checkbox) · **Description vente** (html).
  - Inventaire: **Opérations** (Routes ? checkboxes) · **Logistique** (Responsable avatar many2one, Poids,
    Volume, Délai de livraison au client ?, Code SH ?, Origine des marchandises ?) · **Conditionnement**
    table (Conditionnement · Quantité contenue · Unité de mesure · Achats · Ventes · Société) ·
    **Description pour les réceptions** · **Description pour les bons de livraison** · **Description pour
    les transferts internes** (html).
  - Comptabilité: **Créances** (Compte des revenus ?) · **Dettes fournisseurs** (Compte de charges ?,
    Compte d'écart de prix ?).
- Chatter below (same as V-03). Only tabs were clicked; form stayed clean (not dirty).

## V-12 Variantes de produit — `V-12-variantes-list.jpg`
List default (List · Kanban · Activity). Columns: ☆ · Référence interne · Nom · Valeurs de la variante ·
Prix de vente · Coût · En stock (bold when > 0) · Prévu · Unité. Same filters as V-10 (select: 42 fields).

## V-13 Analyse des ventes — `V-13-analyse-ventes-graph.jpg`, `-pivot.jpg`, `-list.jpg`
No Nouveau. Views: **Graphique** (default) · Tableau croisé dynamique · List. Facets: **Bons de commandes**
+ **Date de la commande : 365 derniers jours** (search box widens to 706 to fit). Graph = **line chart**
by Date de la commande (weekly ticks "17 nov. 2025 …"), measure **Total hors taxes**, filled points.
Mesures: # de lignes · Montant de la remise · Montant hors taxes à facturer · Montant hors taxes facturé ·
Poids brut · Qté à facturer · Qté à livrer · Qté commandée · Qté facturée · Qté livrée · Remise % · Total ·
Total hors taxes · Volume — Nombre.
Pivot: columns Total ▸ Ventes (team), measure Total hors taxes; rows by month.
List: Date de la commande · Commande associée · Produit · Vendeur · Équipe commerciale · Total; pager /361.
Filtres: Devis · ✓Bons de commandes — Date de la commande ▸ — À facturer · Entièrement facturé — custom.
Regrouper par: Vendeur · Équipe commerciale · Client · Pays du client · Secteur d'activité du client ·
Produit · Variante de produit · Catégorie de produit · Statut — Date de la commande ▸ — select (24).

## V-14 / V-15 / V-16 Analyse by Vendeurs / Produits / Clients
- V-14 "Analyse des ventes par vendeurs": Graphique · Tableau croisé dynamique; facets Date : 365 derniers
  jours + group-by **Vendeur**; bar chart, active buttons Barres · Empilé · Descendant.
- V-15 "Analyse des produits de la vente" (breadcrumb truncated "Analyse des produits de l…"): **pie chart**
  (Graphique circulaire active; no stacked/sort buttons), Odoo categorical palette.
- V-16 "Analyse des ventes par clients": group-by **Client**, bar chart sorted descending, rotated labels.

## V-20 Paramètres — `V-20-parametres.jpg` (+ metrics)
Control panel: **Enregistrer** (primary) · **Ignorer** (secondary) · title Paramètres; search box centred
(searches settings). Left sidebar 217 wide (`#f9fafb`, right border): one 40px row per app (icon + name
13px), selected row bg `#e6f2f3` with a 2px teal inset bar on the left. Main: section headers
(full-width band `#e7e9ed`, 15px / 500, p 11.2px 16px 11.2px 32px), settings in two columns of 472px boxes:
checkbox (teal when on) left, title 14/500, description muted (76 % opacity), optional "?" help icon,
optional "→ link" (teal 500).
Ventes block (nothing changed):
- **Catalogue de produits**: [x] Variantes (→ Attributs) · [ ] Grille d'entrée des variantes · [x] Unités
  de mesure (→ Unités de mesure) · [ ] Envoyer le contenu par email. · [x] Conditionnements de produits.
- **Tarif**: [ ] Remises · [ ] Remises, Fidélité & Cartes-Cadeaux · [ ] Listes de prix · Compte client
  (no checkbox) · [ ] Marges.
- **Devis & Commandes**: Valeurs par défaut · [ ] Modèles de devis · [ ] Avertissements de vente ·
  Constructeur de devis en PDF · [ ] Verrouiller les ventes confirmées · [x] Facture pro forma.
- **Expédition**: [x] Modes de livraison · [ ] Connecteur UPS · DHL Express · FedEx · USPS · Bpost ·
  Easypost · SendCloud · Shiprocket.
- **Facturation**: Politique de facturation · Acomptes.
- **Connecteurs**: [ ] Synchronisation Amazon.

## V-21 … V-29 Configuration lists
| ID | Breadcrumb | Nouveau | Views | Columns | Search (Filtres / Regrouper par) | Notes |
|---|---|---|---|---|---|---|
| V-21 | Équipes commerciales | yes | list only | ⠿ handle · Équipe commerciale · Alias · Chef d'équipe | Archivé / Chef d'équipe | draggable rows; "Alias inactif" text |
| V-22 | Modes d'expédition | yes | list | ⠿ · Mode de livraison · Fournisseur | Archivé / Fournisseur | 1 row |
| V-23 | Étiquettes | yes | list (inline edit) | Nom de l'étiquette · Couleur (colour square) | — / — | editable in place, not clicked |
| V-24 | Attributs | yes | list | Attribut · Type d'affichage · Mode de création des variantes | — / — | empty: blank striped rows only, no help box |
| V-25 | Catégories de produits | yes | list | Catégorie de produit (full path "A / B") | — / — | 54 rows |
| V-26 | Fournisseurs de paiement | no | Kanban (default) · List | — | Installé / Fournisseur · État | cards: logo left, name, small primary **Installer** bottom-right (not clicked) |
| V-27 | Icônes de paiement (menu "Modes de paiement") | yes | List · Kanban | Nom · Actif | ✓Modes disponibles / — | empty state + link "→ Configurer un fournisseur de paiement" |
| V-28 | Catégories d'unités de mesure | yes | list | Catégories d'unités de mesure · UdM (tag pills; reference unit teal-light) | — / — | 7 rows |
| V-29 | Plans de la commande (menu "Plans d'activité") | yes | list | Nom · Nombre d'étapes · Département | Archivé / — | empty state "Ajouter un nouveau plan" |

## Wholesale pass — TRIAL `mosaid-test-2` (Odoo **20.0+e**), 2026-11-18

Trial only (Ali's OK of 2026-11-18). Light theme set on the trial user (Préférences › Thème: Système → **Clair**).
Settings ticked in the trial: Ventes › **Remises**, Ventes › **Listes de prix** (no "advanced rules" radio exists in 20.0:
the box only gains a "→ Listes de prix" link). Viewport 1280×575 (info bar). Screens in `replica/screens/ventes/`.
Records used are all `ZZ-TEST …` (see `inventaire.md` wholesale table). Pixel reference stays 17.0; these are behaviour.

| ID | Screen / state | Status | Screens |
|---|---|---|---|
| V-40 | Paramètres › Tarif: Remises ☑ "Accorder des remises sur les lignes de commande." · Listes de prix ☑ (?) "Un produit peut avoir plusieurs prix, remises automatiques, etc." + link "→ Listes de prix" | documented | V-40-parametres-tarif-remises-listes-prix |
| V-41 | Produits › **Listes de prix** — list: ☐ · ⠿ · Nom de la liste de prix · Groupes de pays; views list/kanban; row "Par défaut" | documented | V-41-listes-prix-list |
| V-42 | Liste de prix — form (new): title placeholder "par ex. Revendeurs USD", header button **Imprimer**, smart button "Daily Rates", field Groupes de pays, one tab **Règles** (Appliquer sur · Quantité min… · Validité · Prix; optional col Validité) | documented | V-42-liste-prix-form-new |
| V-43 | Dialog "Créer Règles de liste de prix": Apply ○Remise ○Surcharge ●Prix fixe (default) · Prix fixe 0,00 · right: Catégorie "Toutes les catégories" · Produit "Tous les produits" · Quantité minimum 0,00 · Validité; footer Enregistrer & Fermer · Enregistrer & Créer · Ignorer | documented | V-43-…prix-fixe, V-43b-…remise, V-43c-…qte-min |
| V-43b | same, Apply = Remise: "Remise [0,00] % on [prix de vente]" · Arrondir à · Ajouter; footer hint "Example: 100,00 DH × 0,9 + 0,00 DH = 90,00 DH" (live). Prix fixe shows "par Unité(s)" | documented | idem |
| V-44 | Liste de prix form with 2 quantity-break rules: "ZZ-TEST Carreau 60x60 · 10,00 · 10 % de remise sur prix de vente" and "… · 50,00 · 80,00 DH"; trash per row; "Ajouter une ligne" | documented | V-44-liste-prix-form-regles-paliers |
| V-45 | Client form › Ventes & Achats › VENTES: **Liste de prix** (?) many2one + "→" internal link (per-customer price list) | documented | V-45-client-liste-prix-champ |
| V-46 | Quote over credit limit: **orange alert above the sheet** "<Client> a atteint sa limite de crédit de : 1 000,00 DH / Montant total dû (y compris ce document) : 2 160,00 DH" — warning only | documented | V-46-devis-alerte-limite-credit |
| V-47 | Quote line with price list: Prix unitaire stays 100,00, **Rem.% 10,00** filled by the price list (qty 20 ≥ 10), Montant 1 800,00; red forecast icon next to qty (no stock) | documented | V-47-devis-ligne-remise-liste-prix |
| V-48 | Line optional columns: Produit · Variante de produit · Délai · Marge · Marge (%) · Taxes ☑ · **Rem.%** ☑ · Coût unitaire · Hors taxes · Toutes taxes comprises. (No "Qté de conditionnements" here: UoM/packaging is off in the trial) | documented | V-48-devis-colonnes-optionnelles-rem |
| V-49 | Button **Remise** (above totals) → dialog "Remise": Remise [0] % · ●Sur toutes les lignes de commande ○Remise globale ○Montant fixe; Appliquer · Ignorer (closed with Ignorer). Totals block also shows "Avantage total 240,00 DH" and "Marge (100%)" | documented | V-49-dialog-remise-globale |
| V-50 | **Confirmer on a quote over the limit is NOT blocked**: order goes to "Commande client" at once, no dialog; the orange alert disappears after confirmation. Smart button "Livraison 1"; badge "Non livré"; lines gain Délivré · Facturé | documented | V-50-commande-confirmee-sans-blocage-credit |

Measurements (light theme):
- Credit alert `.alert.alert-warning` 16,149 1233×58 | 14/400/21 | #623f04 | bg #fdecce | p 8px 16px | m 0 0 8px | b L #fbd89d | r 6px.
- Rules dialog `.modal-content` 980 wide | r 8px | sh 0 8px 16px rgba(0,0,0,.15); header 60 high p 16 b B#dee2e6; title 18.2/500 #000;
  primary buttons 32 high bg #714b67 p 5px 10px r 6px 14/500 #fff; Ignorer bg #fff b #ced4da; labels 14/500 #212529.
- Price list list: header th 40 high 14/400 #495057 inset-shadow #dee2e6; row 39 high b B#dee2e6; Nouveau 79×32 bg #714b67 r 6px.
- Price list form: sheet p 24px b #dee2e6 r 8px; name input 33.6/500/40.32 #000; active tab 14/400 #714b67 b-top #714b67 r 6 6 0 0;
  rule rows 37 high; Prix cell 407 wide.
- Line Rem.% column 59 wide (th 14/400 #495057, td #212529, p 8px 4.8px).
Odoo 20 vs 17 differences seen: pricelist rules are a dialog with Apply radios and live example (17: inline/advanced mode setting);
price-list discount shows in Rem.% instead of a lowered unit price; "Remise" global-discount button on quotes; Ventes has no "À facturer" menu in the trial.

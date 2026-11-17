# 00 — Global chrome and shared anatomy (Odoo 17.0 Enterprise, FR)

Frame: CSS viewport 1280 × 631 (see README). Shorthand: `x,y WxH | size/weight/line-height | colour | bg | p | m | b | r | sh`.
Screens: `replica/screens/ventes/G-*.jpg` (shared chrome was captured while in Ventes).

## G-00 Design tokens seen (rendered values)

| Token | Value | Where seen |
|---|---|---|
| Font family | system stack, first `-apple-system` (→ Segoe UI on Windows) | everywhere |
| Base text | 14px / 400 / 21px, `#374151` | body, list cells |
| Strong text | `#111827` | headings, list headers (500), menu brand |
| Muted text | `#5f636f` | dropdown section headers, facet remove ×; pivot measure row `#374151` at 76 % opacity |
| Page background | `#f9fafb` | body behind views, kanban area |
| Surface | `#ffffff` | navbar, control panel, list rows, dropdowns, dialogs |
| Border / divider | `#d8dadd` (1 device px = 0.67 CSS px at 150 %) | control panel bottom, list rows, dropdown frame |
| Light grey button | bg `#e7e9ed`, text `#374151`, border same as bg | secondary buttons, pager, view switcher (inactive) |
| Primary (brand) | `#714b67` (text white) ; hover/focus `#52374b` | Nouveau, Ajouter, facet "filter" label |
| Primary light | bg `#f1edf0`, text + border `#714b67` | active "Mesures" toggle in pivot/graph |
| Action/teal | `#017e84` | links, active view-switch border, group-by facet bg, chatter tabs, small link buttons |
| Teal light | `#e6f2f3` | active view-switch bg, active toggle bg |
| Info teal-blue | `#0180a5` | `text-info` amounts (list total of confirmed orders) |
| Success | `#28a745` | badge "Bon de commande", "Arrivée" button |
| Info | `#17a2b8` | badge "Devis" |
| Neutral badge | `#d8dadd` | badge "Annulé" |
| Danger | `#dc3545` (systray counters), `#d44c59` (upgrade counter) | badges |
| Selected row | bg `#d1ecf1`, border `#bcd4d9` | list row selected |
| Radius | 4px standard; 6px app tiles; 800px (pill) badges | |
| Dropdown shadow | `rgba(0,0,0,.1) 0 4.8px 16px 0` | all dropdowns |
| Dialog shadow | `rgba(0,0,0,.15) 0 8px 16px 0` | modals |
| Button | 14px / 500 / 21px, p 5px 10px, h 32px, r 4px | all `.btn` |

## G-00b Font and colour ROLES (what to use where)

Font family everywhere: system stack `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue",
Ubuntu, "Noto Sans", Arial, sans-serif` (renders Segoe UI on Windows). Base 14px / 21px line-height.

| Role | Font (size / weight / line-height) | Colour | Background / border |
|---|---|---|---|
| Navbar bar | — | — | bg `#ffffff`, h 46, no border |
| Navbar app name | 16.8 / 400 / 26 | `#111827` | — |
| Navbar menu button | 14 / 400 / 21 | `#1f2937` | transparent; hover light grey |
| Dropdown item | 14 / 400 / 21 | `#374151` | white menu, border `#d8dadd`, shadow `0 4.8px 16px rgba(0,0,0,.1)` |
| Dropdown section header | 13 / 500 / 19.5 | `#5f636f` (muted) | — |
| Control panel | — | — | bg `#ffffff`, bottom border `#d8dadd` |
| Breadcrumb current (list) | 16.8 / 400 / 25.2 | `#374151` | — |
| Breadcrumb parent (form) | 13 / 500 / 16.25 | `#017e84` (link) | — |
| Breadcrumb current (form) | 14 / 400 / 17.5 | `#374151` | — |
| Primary button | 14 / 500 / 21 | `#ffffff` | bg + border `#714b67`; hover/focus `#52374b`; r 4px; h 32 |
| Outline-primary button (Nouveau on forms) | 14 / 500 | `#714b67` | transparent bg, border `#714b67` |
| Secondary button | 14 / 500 / 21 | `#374151` | bg + border `#e7e9ed` |
| Light-primary (toggle "on", e.g. Note, Mesures while open) | 14 / 500 | `#714b67` | bg `#f1edf0`, border `#714b67` |
| Link / link-button | 14 / 500 | `#017e84` | — |
| Search box | 14 / 400 | `#374151`; placeholder grey | white, border `#d8dadd`; **focused border `#74b4b9`** |
| Filter facet label | 14 / 500 | `#ffffff` | `#714b67` |
| Group-by facet label | 14 / 500 | `#ffffff` | `#017e84` |
| Facet value | 14 / 400 | `#374151` | `#e7e9ed` |
| View switch active | icon `#111827` | — | bg `#e6f2f3`, border `#017e84` |
| List header text | 14 / 500 / 21 | `#111827` | white, bottom border `#d8dadd` |
| List cell text | 14 / 400 / 21 (reference column 500) | `#374151` | white; row border `#d8dadd` |
| List footer sums | 14 / 500 | `#111827` | — |
| Muted / secondary text | — | `#374151` at 76 % opacity, or `#5f636f` | — |
| Cancelled / muted row | — | grey (decoration-muted) | — |
| Amount "info" | 14 / 500 | `#0180a5` | — |
| Status badge | 12 / 500 / 13.2 | `#ffffff` | pill; Devis `#17a2b8`, Bon de commande `#28a745`, Annulé `#d8dadd` (dark text) |
| Tag pill (taxes, tags) | 13 / 400 / 13 | `#3c3c3c` (or tag colour pair) | `#e6dddd` (default tag), pill |
| Form sheet | — | — | white, border `#d8dadd`, r 4px, p 24px, on page `#f9fafb` |
| Form title (h1) | 33.6 / 500 / 40.32 | `#111827` | — |
| Form label | 14 / 500 / 21 | `#111827` | — |
| Form value / input | 14 / 400 / 21 | `#374151` | bottom border transparent; focus `#017e84` |
| Form group separator | 13 / 700 / 19.5, UPPERCASE | `#374151` | 1px `#e6e6e6` underline |
| Notebook tab | 14 / 400 / 21 | active `#111827`, idle `#374151` | border `#d8dadd`, active bottom white |
| Statusbar current step | 14 / 500 | `#111827` | bg `#e6f2f3`, border `#017e84` |
| Statusbar other step | 14 / 500 | `#374151` | `#e7e9ed` |
| Smart button | label 12 / 400, value 12 / 500 | label `#374151`, value `#714b67` | border `#d8dadd`, r 4px, h 33 |
| Kanban card title | 15.4 / 500 / 18.48 | `#111827` | card white, border `#d8dadd`, no radius |
| Dialog title | 16.8 / 500 / 25.2 | `#111827` | header bottom border `#d8dadd` |
| Empty-state title | 20.1 / 700 / 30.2 | `#111827` | — |
| Empty-state body | 16.1 / 400 / 24.15 | `#374151` | white help box with white glow |
| Settings section band | 15 / 500 / 18 | `#111827` | `#e7e9ed` |
| Settings sidebar item | 13 / 400 / 40 | `#374151`, selected `#111827` | selected bg `#e6f2f3` + 2px teal left bar |
| Loading toast | ~13 / 400 | `#ffffff` | `#714b67`-ish purple box bottom-right: "En cours de chargement…" |
| Tooltip | ~13 / 400 | `#ffffff` | near-black box, small arrow |
| Systray counter | 9.8 / 400 | `#ffffff` | `#dc3545` (`#d44c59` upgrade) |

## G-01 Home app grid — `G-01-home-grid.jpg`, `G-01-home-grid-half.jpg`

- Opened by the 9-dot / app icon at far left of navbar (`Menu d'accueil`, link). URL `#action=menu`.
- Background: company custom image (brown, MON ATELIER logo watermark centred). Default Odoo background is
  `background-light.svg`, colour `#e7e9ed`, `background-size: cover`.
- Navbar on home: only the home toggle (left) and the systray (right); no app name, no menus.
- Hidden search input at top (typing anywhere filters apps; 163×1 until used).
- Grid `.o_apps`: starts x 223, y 94 (margin-top 48px), width 818 → **6 columns**, column pitch 137px, row pitch 131px.
- Tile `.o_app`: 136×115, p 8px, r 6px, link colour `#017e84`.
  - Icon 70×70, bg white, p 10px, r 6px, shadow `rgba(0,0,0,.2) 0 0 0 1px inset` + 5 soft layered shadows (0.02 alpha, 1/2/4/8/16px).
  - Caption below, m-top 8px, 14/400/21, **white**, text-shadow `rgba(0,0,0,.75) 0 1px 2px, rgba(0,0,0,.05) 0 2px 5px, rgba(0,0,0,.05) 0 0 5px`.
- 33 tiles, in order: Discussion, Calendrier, To-do, Rendez-vous, Connaissances, Contacts, CRM, Ventes,
  Tableaux de bord, Point de vente, Comptabilité, Documents, Projet, Feuilles de temps, Planning, Assistance,
  Sondages, Achats, Inventaire, Fabrication, Qualité, Code-barres, Signature, Employés, Paie, Présences,
  Recrutement, Congés, Notes de frais, WhatsApp, IoT, Applications, Paramètres.

## G-02 Top navbar — `G-02-list-chrome-1280.jpg`

`.o_main_navbar` 0,0 1280×46, bg white, p 10px 0, no border/shadow (the control panel's bottom border makes the line).
Left → right:
1. Home toggle (app icon of current app, coloured) at x≈16, 26×26 → opens G-01. Label (aria) `Menu d'accueil`.
2. App name `.o_menu_brand` "Ventes": x 39 (m-left 16px), 16.8px / 400 / 26px, `#111827`, r 4px.
3. Section menus (`.o_menu_sections`), each a button 14/400, `#1f2937`, p 0 8.82px, h 26, r 4px, transparent 1px border.
   Clicking opens a dropdown (G-07). Hover = light grey bg.
4. Systray (right, x 1004–1280, h 26), see G-03..G-06.

## G-03 Systray — `G-03-systray-activities.jpg`, `G-04-systray-messages.jpg`, `G-06-systray-presences.jpg`

Order left → right (all 26px tall, icons ~18px, `#374151`):

| Item | Label (title/aria) | Width | Behaviour |
|---|---|---|---|
| Red dot | `Présences` | 27 | dropdown 160×82: one green button **Arrivée** (icon sign-in) 143×32 bg `#28a745` (check-in — not clicked). Dot red = not checked in. |
| Upgrade | `Mise à niveau disponible` | 41 | icon + counter badge `#d44c59` (not opened: leads to upgrade flow) |
| Phone | `Ouvrir le softphone` | 33 | VoIP softphone (not opened) |
| Chat bubble | `Messages` | 51 | counter badge `#dc3545`; dropdown G-04 |
| Clock | `Activités` | 43 | counter badge `#dc3545`; dropdown G-03 |
| Tools | `Activer Studio` | 29 | Studio (not opened: edit mode) |
| Avatar | user menu | 52 | 26×26 square avatar r 4px (letter "A" on red) → G-05 |

Counter badge: 9.8px / 400, white, p 3px 6px, m-right −4.9px, sits top-right of icon, r pill.
No company switcher shown (single company in this account).

**Activités dropdown** `.o-mail-ActivityMenu` 350 wide, white, no padding. One row per model with activities:
`.o-mail-ActivityGroup` 350×60, p 8px, bottom border `rgba(0,0,0,.13)`: app icon 42×42 left; title (model
name, `#111827`); below 3 counters as link buttons "N En retard" (teal `#017e84`, 500) · "N Aujourd'hui" ·
"N Futur(e)(s)" (grey). Footer link **Demander un document** (centred, 500).

**Messages dropdown** `.o-mail-MessagingMenu` 450×398. Header 39 tall, bottom border: tabs **Tous** (active,
teal 500) · **Chats** · **Canaux**, right link **Nouveau message**. Rows `.o-mail-NotificationItem` 435×65,
p 8px 16px 8px 8px, gap 8px, unread bg `#f0f2f4`: avatar 40×40 r 4px (+ green online dot), bold name,
right-aligned relative date ("il y a 6 jours"), one-line preview muted, red count pill. OdooBot suggestion
rows have a primary **Installer** button + ×. Scrolls.

## G-05 User menu — `G-05-user-menu.jpg`

Dropdown 182×269 at right edge. Items (14/400, p 3px 20px, h 27):
Documentation · Assistance · Raccourcis (right: `CTRL+K` hint) · Mode sombre (right: toggle switch) ·
— divider (m 8px 0, top border `#d8dadd`) — Mon profil · Mes bases de données · Mon abonnement ·
— divider — Se déconnecter.
(Nothing clicked: dark-mode toggle not tried.)

## G-07 Navbar dropdown menu (any app) — `V-00-menu-configuration-open.jpg`

`.o-dropdown--menu` bg white, p 8px 0, m 4px 0 (opens 4px below the button), 1px `#d8dadd` border, r 4px,
shadow `rgba(0,0,0,.1) 0 4.8px 16px`. Max height ≈403px then scrolls.
- Item: 14/400/21, `#374151`, p 3px **20px**, h 27.
- Section header (`.dropdown-header`): 13px / 500, `#5f636f`, p 8px 20px 1.3px, m-top 3.9px.
- Item under a header: p-left **32px** (indented).

## G-08 Control panel — on every view

`.o_control_panel` 0,46 1280×57, bg white, p 8px 16px 16px, bottom border `#d8dadd`, gap 4px. Three zones:
1. **Left**: primary button **Nouveau** (14/500, white on `#714b67`, p 5px 10px, h 32, r 4px) then
   breadcrumb (`Devis`, 16.8px / 400, `#374151`) then a **gear icon** (tooltip `Actions`) → G-09.
   When drilled into a record: breadcrumb "Devis / S00974" (parent is a teal link).
2. **Centre**: search bar G-10 (x 434, 384 wide; grows when more facets).
3. **Right**: pager G-11 then view switcher G-12.
In selection mode (rows ticked) the centre is replaced by the selection bar (see V-01-select).

## G-09 Gear menu (action menu of the view) — `V-01-gear-menu.jpg`

Items with icons: **Importer des enregistrements** (icon), **Tout exporter** (icon upload) — divider —
**Connaissances** ▸ (submenu, icon) — divider — **Feuille de calcul** ▸ (submenu, table icon).
Hovering the gear shows a dark tooltip "Actions".

## G-10 Search bar — `V-01-search-dropdown.jpg`, `V-01-search-date-expanded.jpg`, `V-01-search-favoris-save.jpg`

- `.o_searchview` 384×32, white, p 4px 10px, 1px `#d8dadd` border, r 4px 0 0 4px (left half), magnifier icon left.
- Facet: bg `#e7e9ed`, r 4px, h 23. Label part 27 wide: icon on colour — **filter** facet `#714b67` (funnel),
  **group-by** facet `#017e84` (layers icon); values 14/400 p-left 8px; remove × (`#5f636f`, p 0 8px).
- Input placeholder **Rechercher...** 14/400.
- Toggler (caret) 29×32 at right, 1px border, r 0 4px 4px 0.
- Typing shows "Rechercher <champ> pour : …" suggestions (not exercised here).
- Dropdown `.o_search_bar_menu`: 625 wide, white, p 16px 0, 1px border, r 4px, same shadow, m-top 8px.
  Three columns (208 wide, p 0 16px, right border `#d8dadd`), each with a title (15.4px / 500 / 18.48,
  `#111827`, icon before: funnel / layers / star) and items (14/500, p 3px 20px, h 27). Selected item: ✓ before.
  - Filter with dates (e.g. "Date de création") has a caret ▸; click expands options in place:
    months (current, −1, −2: "novembre", "octobre", "septembre"), quarters "T4 T3 T2 T1", years "2026 2025 2024".
  - Last item of Filtres: **Ajouter un filtre personnalisé** → dialog G-13.
  - Regrouper par: items, divider, then a `<select>` **Ajouter un groupe personnalisé** listing every field.
  - Favoris: **Enregistrer la recherche actuelle** ▸ expands: text input (pre-filled with view name, 119×24,
    bottom border only `#e7e9ed`), checkboxes **Filtre par défaut**, **Partagé**, primary button **Enregistrer**
    (not clicked).

## G-11 Pager

`1-80 / 308` text (14/400, `#374151`), then two buttons ‹ › joined (each 31×32, bg `#e7e9ed`, r 4px on outer
corners). Page size 80 for lists. Clicking the value makes it editable (not exercised).

## G-12 View switcher

Buttons 35×32 joined (m-left 1px), p 5px 10px, icon only, tooltip on hover (dark). Inactive: bg `#e7e9ed`,
text `#374151`. Active: bg `#e6f2f3`, 1px border `#017e84`, icon `#111827`. Order and tooltips seen:
Liste · Kanban · **Calendar** · **Tableau croisé dynamique** · **Graphique** · **Activity** (two tooltips
are in English in this build — copy as seen, or translate: Calendrier / Activité).

## G-13 Dialog (modal) — `V-01-dialog-custom-filter.jpg`

- Dialog box: centred, width 980 (m 0 150px at 1280), p-top 28px from viewport top area; content white,
  1px `rgba(0,0,0,.2)` border, r 4px, shadow `rgba(0,0,0,.15) 0 8px 16px`.
- Header: p 16px, bottom border `#d8dadd`; title 16.8px / 500, `#111827`; close × (30×30, p 8px) at right.
- Body p 16px. Footer p 15.5px, top border, gap 4px, buttons LEFT-aligned: primary then secondary
  (**Ajouter** / **Annuler**).
- Backdrop dims the page (grey).
- Example "Ajouter un filtre personnalisé": text "Faire correspondre au moins un règles suivantes :", rule row
  [field picker "Vendeur"] [operator select "est dans" ▾] [value input], right icons + (add), hierarchy
  (sub-rule), trash; link **Nouvelle règle** (teal).

## G-14 Tooltips

Dark rounded box under the element (e.g. "Actions", "Kanban", "Graphique"), white 12–13px text, small arrow.

## G-15 List view anatomy — `G-02-list-chrome-1280.jpg`, `V-01-devis-list.jpg`

- Table full width; header row 40 tall, white, bottom border `#d8dadd`, th 14/500 `#111827`, p 8px 4.8px.
  First column = select-all checkbox (41 wide, p 8px 4px 8px 16px). Last column (32 wide) = optional-columns
  toggle (sliders icon, 18×14) → dropdown of checkboxes + **Ajouter un champ personnalisé**.
- Sortable headers: click sorts (arrow appears).
- Data row 41 tall, white cells, p 8px 4.8px, bottom border `#d8dadd`; text 14/400; numbers right-aligned.
- Text overflow: ellipsis "…" in cells (e.g. "ADMINISTRATIO…", "Bon de comman…").
- Many2one with avatar: 26px square letter avatar (r 4px) before the name.
- Status badge: pill, 12px / 500 / 13.2, white text, p 3px 9.84px, r 800px.
- Activity cell: clock icon (grey when none, coloured when planned) → activity popover.
- Footer (tfoot) row 37 tall: sums under numeric columns (14/500, `#111827`).
- Selected row: bg `#d1ecf1`, bottom border `#bcd4d9`.
- Group rows (Regrouper par): 32 tall, caret ▸ + "Name (count)" 14/500, p 5px 4.8px 5px 16px, sums in numeric columns.
- Horizontal scrollbar visible at bottom when table wider than viewport.

## G-16 Kanban anatomy — `V-01-devis-kanban.jpg`

Area bg `#f9fafb`, p 8px. Cards 400×77 in 3 columns (pitch 416), m 4px 8px; card box white, p 8px, 1px
`#d8dadd` border, no radius, no shadow. Title 15.4px / 500 `#111827`; right-aligned amount 14 / **700**;
second line muted reference + date + activity clock (teal); status badge bottom-right 10.5px pill.

## G-17 Calendar anatomy — `V-01-devis-calendar.jpg`

No "Nouveau" button in this action. Toolbar 1280×49 (p 8px 16px, bottom border): ← → buttons (joined,
35×32), scale dropdown **Mois** ▾ (options: Jour · Semaine · Mois · Année · toggle **Afficher les week-ends**),
**Aujourd'hui** button (96×32), title "novembre 2026" (15.4px / 500). Right: sidebar toggle icon.
Month grid 1070 wide: day headers "LUN. MAR. MER. JEU. VEN. SAM. DIM." (14/500, borders `#d8dadd`), ISO week
numbers in a left column (12px, `#808080` on `#f2f2f2`), today's date in a red filled circle (white text).
Right sidebar 210 wide white: mini month calendar "novembre 2026" with ‹ ›, weekday letters L M M J V S D,
today circled teal. (No filters panel on this action.)

## G-18 Pivot anatomy — `V-01-devis-pivot.jpg`

Toolbar under control panel: **Mesures** ▾ (primary filled at rest; light-primary bg `#f1edf0`,
border+text `#714b67` while its menu is open), **Insérer dans feuille de calcul** (secondary), then icon buttons joined: Inverser les axes ·
Tout déplier · Télécharger le xlsx.
Table: header cells bg `#f9fafb`, p 8px 4.8px; row headers white with left/right borders, ⊟/⊞ icons
(click → group-by dropdown listing Regrouper par options + custom group select); value cells 14/500 on
`#f9fafb`. Default: rows = Date (months), column = Total, measure = Total.
Mesures list (Ventes): Montant à facturer · Montant hors taxes · Montant impayé · Poids d'expédition ·
Pourcentage d'acompte · Taux de change · Taxes · Total — divider — Nombre.

## G-19 Graph anatomy — `V-01-devis-graph.jpg`

Toolbar: **Mesures** ▾, **Insérer dans feuille de calcul**, then joined icon groups: Graphique à barres
(active) · Graphique linéaire · Graphique circulaire | Empilé (active) | Descendant · Ascendant.
Active icon button: bg `#e6f2f3`, border `#017e84`. Canvas full width (416 tall here); legend on top
("Total", blue swatch); bar colour Odoo blue (≈ `#1f77b4`); y axis "14,00M…0,00"; x labels rotated 45°;
axis title under x ("Client").

## G-20 Activity view anatomy — `V-01-devis-activity.jpg`

Table white: first column 300 wide (records), then one column per activity type (header 14/500, p 16px,
words wrap): Email · Appeler · Réunion · Vente incitative de la commande · À faire · Rappel ·
Télécharger un document · Demander une signature · Approuver · (sliders toggle). Under the table:
link **+ Planifier une activité** (teal). Empty here (no activities on "Mes devis").

## G-21 Form view anatomy (measured on Ventes order — details in ventes.md V-03, metrics V-03-form-confirmed.metrics.json)

- Always editable (Odoo 17). Dirty state shows ☁ "Enregistrer manuellement" and ↺ "Ignorer les changements"
  icons (26×18) right of the breadcrumb; hidden (visibility) when clean.
- Control panel on a form: Nouveau becomes outline-primary; breadcrumb 2 lines (parent link over record
  name) + gear; smart buttons centred (105×33 each, joined, extra ones go into **Plus ▾**); right: record
  pager "N / M" ‹ ›.
- Statusbar row under the control panel: action buttons left (primary first), status chevrons right.
  While an action loads, all its buttons are disabled (faded) and a purple toast "En cours de chargement…"
  appears bottom-right.
- Sheet: white card x 16 → 1249, p 24px, r 4px, on `#f9fafb`; h1 title; two-column groups (label column
  ≈160px); "?" help marks are teal superscripts with a tooltip.
- Notebook tabs touch the sheet edges (m 0 −24px); tab content groups separated by uppercase separators.
- One2many editable list inside the sheet, with "Ajouter une ligne"-type links under the rows.
- Chatter: below the sheet at ≤ 1280 px wide (side-by-side only on very wide screens — not seen).

## G-22 Chatter (shared by every record) — see ventes.md V-03-chatter

Top bar: **Envoyer un message** (primary) · **Note** · **WhatsApp** (when installed) · **Activités**;
right: search, paperclip, followers count, **Abonné(e)** / **Suivre**. Composer, note, activity dialog,
followers dropdown, message thread with date separators and tracking lines.

## G-23 Empty state (any list/kanban with no records) — ventes.md V-09, metrics V-09-*.metrics.json

Sample rows faded in the background; centred white box (650 wide, r 20 %, white glow), illustration
(document with smile on a purple disc), bold title, grey body text or a "→ link".

## G-24 Settings page anatomy — ventes.md V-20, metrics V-20-parametres.metrics.json

Enregistrer / Ignorer in the control panel; app list sidebar on the left; grey section bands; two-column
setting boxes with checkbox, title, muted description, optional "→ link".

## G-25 Not documented yet (global)

Command palette (Ctrl+K), keyboard-shortcut overlay (Alt), dark mode, error dialogs, toasts other than
loading, Discuss full app, company switcher (single company here), user preferences dialog, phone width.

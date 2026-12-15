# Mosaid design system — v0.3

> **Status, 2026-11-17 (read first).** Ali's order of work: (1) the office screens are copied pixel by pixel from the Odoo catalogue (`replica/odoo-catalogue/`), with Mosaid's name, logo and colours; (2) only then the Mosaid-only screens (owner home, "who owes you", face + PIN login, worker flow, Checker list, picture / speaker layer) are redone on that look.
> So in this file: **sections 1.2, 3, 4 and 6 and the tokens stay valid** (status shapes, text layer, RTL, accessibility). **The office component specs in section 2 and the office preview pages 01–04 are superseded by the Odoo catalogue**; keep them only as a reference for where status shapes, photos and the speaker sit on a list, a card and a form. The owner / login pages 05–07 are drafts to restyle later.
> v0.3 (Fable, delegated by Ali) closes the two open questions on the draft status: the document **keeps its dark outline** (two-tone), and amber "watch" and yellow-orange "draft" are pulled apart (new `--mo-warn`, `--mo-draft*` values, dashed border on draft pills). See 1.2. The web app plan is `docs/superpowers/plans/2026-11-18-plan-4b-web-app.md`.
> 2026-12-14: owner replaced amber/yellow with orange braise + indigo draft ("Option A"). "Watch" is now a warm red-orange, "draft" is brand indigo with its dashed border and document shape. The v0.3 note below is history.
> v0.2 applies Ali's four answers: text on by default on owner screens; money-notes picture kept; Odoo's usual French labels; "in progress" = loop icon, "draft" = yellow-orange document.

Date: 2026-11-17. For the web app (later wrapped with Capacitor for Android and iPhone: same screens).
Tokens: `design/tokens.css` (source of truth; `preview/tokens.css` is an identical copy for the preview server).
Reference implementation of every component: `preview/mosaid-ui.css` and the pages in `preview/` (start at `preview/index.html`).

## 0. What this is

Two layers, one system.

1. **Office layer** (people who read French): the screen structure and workflow of the ERP Ali uses today, rebuilt in our own code. App grid home, top menu, control panel (New, breadcrumbs, search with facets, view switcher, pager), list, kanban, form sheet (action buttons, statusbar, smart buttons, notebook tabs), chatter.
2. **Picture layer** (owners and workers who often cannot read): big numbers, a colour **and** a shape for every status, photos for people, products and customers, a speaker button that says the thing in Darija, face + 6-digit PIN login. No letters unless the person turns the text layer on.

Not taken from the reference ERP: its logo, name, wording, colours, icons, illustrations, and any source code or asset. All copy in the previews is ours. All icons are drawn by us (`preview/mosaid-preview.js`, 24 px grid, 1.8 px stroke, round caps).

The one signature: **the speaker button**. It is a circle with one squared corner, the tail of the m in the logo ("you tell Mosaid, Mosaid tells you"). Nothing else in the UI uses that shape.

## 1. Tokens

### 1.1 Colour

| Token | Hex | Use | Contrast |
|---|---|---|---|
| `--mo-indigo` | #3B2BF5 | primary button, links, selection, current step | white on it 7.37; on white 7.37; on paper 6.66 |
| `--mo-indigo-hover` / `-press` | #2D1FD0 / #2217A3 | hover / pressed; `-press` is also text on indigo-100 | 9.91 on indigo-100 |
| `--mo-indigo-300` | #A49DFB | focus ring and active-menu bar on the dark navbar | 8.06 on ink |
| `--mo-indigo-100` / `-50` | #E7E5FE / #F3F2FF | selected, facet, info pill / hover wash | indigo on 100: 5.98; on 50: 6.65 |
| `--mo-ink` | #0E0E14 | text, navbar | 19.24 on white; 17.39 on paper |
| `--mo-text-2` | #3E4052 | secondary text | 10.19 on white |
| `--mo-muted` | #5A5C70 | labels, meta, column heads | 6.56 on white; 5.93 on paper; 6.20 on surface-2 |
| `--mo-subtle` | #6F7186 | placeholders only | 4.79 on white |
| `--mo-paper` | #F3F3F8 | app background | |
| `--mo-surface` / `-2` | #FFFFFF / #F8F8FC | sheets, cards / table head, hover row | |
| `--mo-line` | #DADBE6 | dividers, card outlines (decoration only) | 1.38, never the only cue |
| `--mo-line-strong` | #85879C | borders of inputs, checkboxes, keys, round buttons | 3.53 on white; 3.19 on paper |
| `--mo-nav-muted` | #B4B5C8 | inactive menu text on the navbar | 9.51 on ink |

### 1.2 Status: colour + shape, always together

| Meaning | Colour | Shape | Fill / text / background | Contrast |
|---|---|---|---|---|
| done, paid, in order | green | **circle** | `--mo-ok` #0B7A4B / `--mo-ok-ink` #075E39 / `--mo-ok-bg` #DFF3E9 | fill 5.39 on white; ink on bg 6.79 |
| watch, due soon, today | orange braise | **triangle** (solid) | `--mo-warn` #D9480F / `--mo-warn-ink` #8A2B06 / `--mo-warn-bg` #FFE8DD | fill 4.30 on white, 3.89 on paper, 4.06 on surface-2, 3.65 on its bg (graphic, needs 3); ink on bg 7.34 |
| late, blocked, wrong | red | **square** | `--mo-danger` #C81E3A / `--mo-danger-ink` #9E1029 / `--mo-danger-bg` #FDE6EA | fill 5.67 on white; ink on bg 6.91 |
| in progress, sent | indigo | **loop** (two cycle arrows) | `--mo-info` #3B2BF5 / `--mo-info-ink` #2217A3 / `--mo-info-bg` #E7E5FE | icon 7.37 on white, 5.98 on bg; ink on bg 9.91 |
| draft | indigo | **document** (two-tone: light fill + dark outline) | fill `--mo-draft` #B8B2FC + outline `--mo-draft-ink` = indigo-press #2217A3 / text `--mo-draft-ink` / `--mo-draft-bg` = indigo-100 #E7E5FE + dashed border `--mo-draft-border` | fill alone 1.94 on white (decoration), so the document always has its outline: outline 12.21 on white, 11.04 on paper, 6.29 against the fill; ink on bg 9.91 |

A plain grey ring (`.mo-dot`) is **not a status**. It marks an empty slot: a step still to come in the statusbar, a PIN try not yet used (a used try becomes a red square). Neutral grey pills (`.mo-pill` without `data-s`) are for tags such as "Note".

Rules:
- A status is never colour alone and never shape alone. Component: `.mo-shape[data-s]` (10 px, `--lg` 20 px). Shapes stay distinguishable in greyscale and for colour-blind users.
- Green, orange and red are **reserved for status**. No green "save" buttons, no red decoration. App tiles use the six categorical hues (`--mo-app-*`: indigo, violet, blue, teal, pink, slate), none of which is a status colour; white glyph on each is 5.36 or better.
- Orange text is always `--mo-warn-ink` (the fill is for shapes).
- Worst status wins when several apply to one thing (red > orange > indigo loop > indigo document > green).
- **Draft outline: it stays.** The two-tone document (light indigo fill, dark indigo outline, folded corner, two text lines) is the only two-tone status shape, which helps in greyscale. Minimum drawn size 10 × 12 px; below that use the pill, not the bare shape.
- **Draft vs info / selected (same indigo-100 tint, since 2026-12-14).** A draft pill, a draft kanban card and a draft status cell carry a **1 px dashed** `--mo-draft-ink` border ("not final yet") and the document shape; an info pill has the loop and no border, a selected row has no dashed edge. A primary button is solid indigo with white text, never a pale tint. Never show a draft without its dashed border or its document.
- **Watch vs danger.** Shape first (triangle vs square), then lightness and hue (orange 47° vs red 25° in CIE LCh). For red-green colour-blind eyes the hue gap mostly vanishes (computed CIEDE2000 between the fills, deuteranopia: 10.7, was 11.7 with amber; dark theme 11.1, was 19.9): the shape carries it.
- A thing is never both: "watch" is about time or risk on something real, "draft" is about a document that does not count yet. A draft that is late shows draft (it has no deadline that counts); once confirmed it can become orange or red.
- The loop is a CSS mask (takes any colour: indigo normally, white on the solid indigo current step). The document is a two-colour SVG background.

### 1.3 Type

| Role | Family | Why |
|---|---|---|
| UI text | **IBM Plex Sans** 400 / 500 / 600, fallback **IBM Plex Sans Arabic** | one design in Latin and Arabic, so French and Arabic screens match; tabular figures for money columns |
| Titles, big numbers, wordmark | **Outfit** 700 (800 for the wordmark and owner amounts) | the brand face; its round digits read from far |

Office scale (base 14): 12 meta and column heads, 13 secondary, **14 body**, 16 breadcrumb and card titles, 20 KPI numbers, 28 record title. Line height 1.45 (1.2 for titles). No all-caps labels.
Touch scale (owner, worker; base 18): 16 smallest allowed, **18 body**, 22 counts, 30 tile numbers and pad keys, 44 the one number a screen is about.
Money: `.mo-num` (tabular figures, never wraps, always left-to-right). French format `90 720,00 MAD` with non-breaking spaces. Owner screens drop the cents.

### 1.4 Space, radius, elevation

- **Space:** 4 px grid: 2, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64 (`--mo-s-1` to `--mo-s-11`).
- **Radius grows with the object:** 4 checkbox, facet, table thumb; 6 office buttons and inputs; 10 kanban cards, dropdowns; 14 sheet, dialog; 24 owner tiles, pad keys, face photos; full for pills and round buttons.
- **Elevation:** office surfaces sit on 1 px borders, not shadows (`--mo-e-1` is barely there). Shadows are for things that float: dropdown `--mo-e-2`, dialog and dragged card `--mo-e-3`. Owner tiles and keys have a **pressable bottom edge** (`--mo-e-key`) that flattens on press, so a non-reader sees what can be tapped.

### 1.5 Density

| | Office (default) | Office on phone / finger | Touch (`data-density="touch"`) |
|---|---|---|---|
| Base text | 14 | 15 | 18 |
| Control height | 34 | 44 | 56 |
| List row | 40 | 52 (card) | 72 |
| Navbar | 48 | 52 | 64 |
| Minimum tap target | 34 (mouse) | 44 | **56** (rule: never under 48) |

Office switches automatically with `@media (pointer: coarse), (max-width: 640px)`. Owner and worker screens set `data-density="touch"` on `<html>`.

## 2. Components

Each has a class in `mosaid-ui.css`. States listed are all drawn there or in `preview/09-composants.html`.

**Navbar** `.mo-nav`. Ink bar, 48 high. Start: home button (indigo square with the m) that opens the app grid, then the current app name (Outfit 700), then the app's menu sections. End: to-do counter, messages counter, company name, user photo. States: menu item default / hover (lighter ink) / current (white text + 3 px indigo-300 bar under it); focus ring `--mo-focus-on-dark`. Phone: sections collapse into a menu button; company name hides.

**App grid** `.mo-apps` / `.mo-app`. 76 px coloured tile with a white line icon and the app name under it; 6 per row on desktop, 3 on phone. A tile may carry a badge: status shape + count (what is waiting in that app). Hover: tile lifts 2 px and gets a white plate. Search field above the grid looks across apps and records.

**Control panel** `.mo-cp`. Three zones: start = **New** (primary) + breadcrumbs (parent links small, current record 16/600) ; centre = search ; end = pager + view switcher. On a form the New button turns secondary, the centre is empty and the pager moves between records. Phone: row 1 = New, title, pager arrows, view switcher (current view + one other); row 2 = search.

**Search with facets** `.mo-search`. Box holds facets then the text input then a caret that opens the panel. Facet `.mo-facet` = coloured kind square (filter icon, indigo; group icon, teal) + label + remove. Panel `.mo-search__panel`: three columns, Filtres, Regrouper par, Favoris; options are check items; status filters show their shape. States: box focus (indigo border + ring), caret open, option hover / checked. Phone: panel becomes one column, full width.

**View switcher** `.mo-views`. Segmented icons: list, cards, calendar, graph. Pressed = indigo-100. Max two views shown on a phone.

**KPI strip** `.mo-kpis` / `.mo-kpi`. Tiles above a list: large shape + number (Outfit 20) + one-line label. Each is a toggle that filters the list (`aria-pressed`). Scrolls sideways on a phone.

**List** `.mo-list`. 36 px header (12/600 muted, sorted column in ink with a caret), 40 px rows, 1 px dividers, selection checkbox first, amounts end-aligned in tabular figures, status pill last, totals in the footer. Customers and products show a 32 px photo, people a 22 px face. States: row hover (surface-2), selected (indigo-50 + checked box), grouped (`.mo-list__group` header rows), empty, loading (skeleton rows), error. Phone: each row becomes a two-line card (reference + amount, then who + status).

**Pill** `.mo-pill[data-s]`. Status shape + word on the tinted background, 12/600. Never a pill without its shape.

**Kanban** `.mo-kanban`, `.mo-kcol`, `.mo-kcard`. Column head = stage shape + name + count + add; under it a 6 px bar split green / orange / red by the cards' status. Card = 56 px product photo, title, reference and customer, quantity in Outfit; footer = status shape + deadline in words, step progress, faces of who works on it. States: hover (indigo border), dragging (lifted, tilted 1.5°), column empty (dashed "add" button only). Phone: one column per screen, swipe with scroll-snap.

**Form sheet** `.mo-formbar` + `.mo-sheet`. Bar under the control panel: action buttons at the start (one primary: the next step of the workflow; the rest secondary; the destructive one as quiet text last), statusbar at the end. White sheet, 14 radius, max 1140 wide. Top edge of the sheet: smart buttons. Then record type (small) and record title (Outfit 28) with a quiet speaker button, then two columns of fields (label 150 px, 13/500 muted; value), then the notebook.
- **Field** `.mo-field` / `.mo-input`: at rest only a bottom hairline; hover = darker line + wash; focus = full indigo border + ring; invalid = red border, tinted background and a message with the red square that says what to fix; read-only = no line. Warnings (not errors) use the amber triangle under the field.
- **Lines table** `.mo-lines`: product photo, name + description, quantity, unit, unit price, tax, total; section rows; "add product / title / remark" links; totals block with the grand total in Outfit 20.

**Statusbar** `.mo-steps`. Arrow-shaped steps. Done = green tint + circle; current = solid indigo + white loop; to come = grey + empty ring (`.mo-dot`). Labels as in Odoo: Devis, Devis envoyé, Bon de commande. Phone: only the current step as a pill, plus one small bar per step (green done, indigo now, grey next).

**Smart button** `.mo-smart button`. Icon or status shape + number (Outfit 16) + what it counts; opens the linked records. Use a status shape instead of an icon when the number is a warning (example: unpaid amount of this customer, red square). Phone: one row that scrolls sideways.

**Notebook** `.mo-tabs`. Tabs 38 high, 14/600; selected = indigo text + 3 px indigo underline. Scrolls sideways when it does not fit.

**Chatter** `.mo-chatter`. Beside the sheet from 1360 px wide (400 px column), under it below that. Header: three buttons (write to the customer = primary, team note, to-do), attachment and follower counts. Then planned to-dos (`.mo-todo`, tinted by urgency: green later, amber today, red late) with done / postpone / remove. Then the thread, newest first, with day separators: messages (`.mo-msg`), team notes (indigo-50 block with a start border and a "Note d'équipe" pill), and tracked changes (`.mo-track`: field, old value, arrow, new value; statuses as pills).

**Number pad** `.mo-pad` / `.mo-key`. 3 × 4, keys 68 high, digits Outfit 30, always left-to-right (also in Arabic). Bottom row: erase, 0, confirm (indigo; grey until the entry is valid). Amount entry places decimals itself; there is no comma key. States: pressed (edge flattens, indigo-100), disabled confirm.

**Face picker and PIN** `.mo-faces` / `.mo-face`, `.mo-pin`. Grid of square face photos (3 per row on phone, 4 on desktop). Selected = 4 px indigo ring + tick badge. Locked account = grey photo + red square lock badge, not tappable. PIN = six dots (ring to filled); wrong = dots turn into red squares and shake once; right = green. Five small rings show tries left; a used try becomes a red square. Desktop: faces on the start side, pad on the end side.

**KPI tile (owner)** `.mo-tile`. White, 24 radius, pressable edge. Holds: picture (56 px tinted square with an icon), the number (Outfit 800, 30), status shape + count, a quiet speaker button, and a text-layer label. A tile whose status is amber or red gets a 3 px outline in that colour. Wide tiles (full row) for money, half tiles for counts. The whole tile is the link; the speaker sits above it. The hero card (`.mo-day-card`, ink) shows the money available with a **countable picture of notes** (one note = 10 000 MAD) and the large speaker that reads the whole day.

**Speaker button** `.mo-speak`. Solid indigo (primary, 56 on touch, 72 in the hero) or quiet (indigo-100, on tiles and rows; 34 in the office). Tap = plays the Darija clip; a ring pulses while it plays (static ring with reduced motion); second tap stops. Every owner tile, every row of an owner list and every owner screen header has one. Voice is never the only way to get the information.

**Bottom bar (owner)** `.mo-tabbar`. Up to five pictures, 56 high targets; current = indigo-100 plate. Words only with the text layer.

**Empty / loading / error / success.**
- Empty `.mo-empty`: a picture in an indigo circle, one sentence saying what will appear here, one button that creates the first record. Owner version: big green tick circle + `0 MAD` + speaker.
- Loading `.mo-skel`: grey bars in the shape of the content (rows, tiles); no spinner pages. Buttons show a spinner inside and keep their width (`.is-busy`).
- Error: red-tinted **square** picture, what failed in plain words, what was kept, a retry button. Owner version: picture + round retry button + speaker.
- Success `.mo-toast`: ink toast with a green circle, the same verb as the button ("Envoyer" → "envoyé"), and an undo link when the action can be undone.

## 3. Text layer (picture mode)

- Owner and worker screens ship with the **French text on** (Ali's call). Every label that is not a digit, `MAD`, a photo, an icon or a shape is wrapped in `.mo-t`.
- The round **Aa** button (shown pressed while text is on) sets `data-text="off"` on `<html>` and hides every `.mo-t`: that is **picture mode**, for people who do not read. The choice is remembered per person. Preview: `?text=0`.
- Every screen must still work in picture mode: nothing may be understandable only through a `.mo-t` label.
- Every control still has an `aria-label` in French (and later Arabic) in both modes.
- Lists on owner screens show at most 4 or 5 rows and use big previous / next buttons with page dots, not a long scroll.

## 4. Right-to-left (Arabic later)

- Only logical CSS: `margin-inline`, `padding-inline`, `inset-inline`, `border-start-*`, `text-align: start / end`. No `left` / `right` anywhere in `mosaid-ui.css` (checked).
- Set `dir="rtl"` and `lang="ar"` on `<html>`; nothing else changes. Check with `?rtl=1` on any preview.
- **Mirror:** layout order, breadcrumbs, statusbar arrows (separate `clip-path` for RTL), back and next arrows, chevrons, the speaker (its waves and its squared corner), progress bars.
- **Do not mirror:** digits, amounts, dates, phone numbers, ICE (`.mo-num` forces left-to-right), the number pad, the PIN dots, the logo, check marks, photos.
- Arabic text uses IBM Plex Sans Arabic at the same sizes with line height 1.6; never letter-spacing on Arabic; no italics.

## 5. Phone width (≤ 640 px) and Capacitor

- Same pages, same components; `preview/08-telephone.html` shows them at 390 px.
- Navbar: menu sections go behind a menu button. Control panel: two rows. Search panel: one column.
- List: rows become cards. Kanban: one column per screen. Form: single column, labels above values, action buttons in a fixed bar at the bottom (primary takes the width, one secondary, the rest behind "more"), statusbar shows the current step only, order lines become photo cards, smart buttons scroll sideways, chatter under the sheet.
- Fixed bars respect `env(safe-area-inset-bottom)`; pages set `viewport-fit=cover`.
- No hover-only information. Nothing smaller than 44 px to tap on office screens, 56 px on owner and worker screens.

## 6. Accessibility

- **Contrast** (computed, WCAG 2.1): all text pairs are 4.5:1 or better; the lowest are placeholder 4.79, green text on white 5.39, muted on paper 5.93. Status shapes as graphics: green 5.39, orange 4.30, red 5.67 on white (3:1 needed); on their own tinted backgrounds 4.65 / 3.65 / 4.78. The draft document relies on its outline (12.21 on white), not its fill. Control borders 3.53 on white, 3.19 on paper.
- Known limits: `--mo-line` (1.38) is decoration and never the only boundary of a control. Disabled buttons are below 4.5 on purpose (allowed) and are never the only explanation of why something cannot be done.
- **Focus:** always visible. 2 px surface gap + 2 px indigo ring (`--mo-focus`); indigo-300 on the navbar; 3 + 4 px on touch screens. Tab order follows reading order; the search panel, menus and dialogs trap and return focus.
- **Targets:** 56 px built, 48 px minimum on owner and worker screens; 44 px on office phone; 34 px with a mouse.
- **Not colour alone:** shapes for status, underline + weight for the current tab, tick for selected face, icon + text for errors.
- **Motion:** only as an answer to an action (press, play, wrong PIN). `prefers-reduced-motion` turns it off; the speaker shows a still ring instead.
- **Screen readers:** icon-only buttons have `aria-label`; shapes inside labelled elements are decorative; the statusbar is an ordered list with `aria-current="step"`; toggles use `aria-pressed`; errors use `role="alert"`, toasts `role="status"`.
- **Photos** in the previews are drawn placeholders. Real photos need a neutral fallback (grey silhouette for people, box for products) and are never the only identifier for office users (name beside it).

## 6b. Wording and photos

- **Wording:** office screens use Odoo's usual French labels and button names (Nouveau, Confirmer, Envoyer par e-mail, Aperçu, Annuler; Devis / Devis envoyé / Bon de commande; Lignes de commande, Autres informations; Envoyer un message, Noter, Activités; Filtres, Regrouper par, Favoris; app names Ventes, Achats, Inventaire, Fabrication, Comptabilité, Contacts, Paramètres). The exact strings come from the Odoo catalogue, not from this file. Never Odoo's logo or product name. Labels on Mosaid-only screens (owner, login, worker, Checker) are ours.
- **Photos:** previews use drawn placeholders. To use real photos, put the files in `preview/photos/` and list them in the `PHOTOS` map at the top of `preview/mosaid-preview.js` (`'face-6': 'hassan.jpg'`, `'pic-window': 'fenetre.jpg'`). No page changes. In the app the same rule holds: one `<Photo>` component, a path from the record, a neutral fallback.

## 7. Where we differ from the reference ERP, and why

| Difference | Why |
|---|---|
| Ink navbar, indigo actions, our own icons (v0.1 choice; to be replaced by the pixel copy with Mosaid colours) | brand |
| Every status has a shape; badges on app tiles; KPI strip on lists | people who read little can still see where the work is |
| Photos on customers, products and people in lists, cards and lines | recognition instead of reading |
| Speaker button on records and on every owner tile | the brand promise; Darija voice |
| Owner mode has no control panel, no tables, no scrolling lists | research: one job per screen, pictures first (`replica/screens-research.md`) |
| Phone form: actions at the bottom, lines as cards, one step shown | a shrunk desktop form is the top complaint about ERP phone apps (`replica/fixes.md`) |
| To-dos tinted by urgency at the top of the chatter | "what must I do on this record" before the history |

## 8. Not designed yet, and half-done notes

- Office screens: stopped on purpose (Odoo catalogue comes first). Pages 01–04 and 09 only received the v0.2 label, shape and text-layer changes.
- "Who owes you" with text on: four rows plus the pager no longer fit in 844 px without a short scroll; decide 3 rows per page or smaller rows when it is restyled.
- Login with text on: the name under the selected face sits close to the selection ring; needs 4 px more.
- KPI wording on the quote list and the smart buttons on the quote form are ours, not Odoo's (Odoo has no such strip); drop or keep when the copy is done.
- `--mo-neutral*` tokens remain for neutral pills; the old grey "draft ring" status no longer exists.


Calendar and graph views, dialogs and wizards, settings pages, print layout of the quote, the worker (shop-floor) screens, the Checker waiting list, dark mode, real illustrations for empty states, and the Arabic wording itself.

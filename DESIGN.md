# Mosaid DESIGN.md

The one place builders and AI agents read before touching the UI (web app, landing, emails). Every value below was read from the code on `main` (4858f2a0, 2026-12-06). If code and this file disagree, the code wins: fix this file in the same PR.

Deeper references (do not duplicate them here): `design/DESIGN-SYSTEM.md` (v0.3, status shapes, contrast maths, picture layer), `brand/logo/README.md` (logo kit), `UI_POLISH_CHECKLIST.md` is a QA tracker, not a spec.

## 0. The five rules (if you read nothing else)

1. **Picture first, text second.** An icon or big number, then a short label. One question per screen on a phone.
2. **Phone first.** Design at 390 px, then check 1440 px. Tap targets 44 px or more with a finger; a mouse gets 36 px controls.
3. **Colour never works alone.** Every status has a colour AND a shape. Green / orange / red mean status only.
4. **Money follows rights.** No right = no figure (hide it, do not grey it). TTC is the amount to pay.
5. **Both languages, always.** Every string in `fr` AND `ar`. Logical CSS only (no `left` / `right`). Western digits only.

---

## 1. Who uses Mosaid

Staff of Moroccan SMEs: BTP and workshops, trading, services. Owner, office clerk, storekeeper, site worker, "métreur".

| Fact | What it means for the screen |
|---|---|
| Many read poorly, in French and in Arabic | Picture or number first, label second. No long paragraphs. Never a code or a stack trace |
| Most work on a phone, often one-handed, often outdoors | 390 px first, big buttons, high contrast, no hover-only information |
| Some owners and workers read nothing | Picture layer: status shapes, big figures, `data-density="touch"` (56 px targets), speaker button (see `design/DESIGN-SYSTEM.md` section 3) |
| Office staff know the usual ERP screens | Familiar structure (list, kanban, form, statusbar, chatter), our colours and wording |
| FR and AR are both first-class | Same layout, mirrored; Arabic is Moroccan standard Arabic, not a translation afterthought |
| Not tech people | No jargon: say "Prix manquant", not "Coût null"; "Formule" pills were flagged as jargon (QA #413) |

Design test for any new screen: *could a person who reads three words of French use it, with a thumb, in the sun?*

---

## 2. Brand

### 2.1 Colours and type

| Brand item | Value | Where defined |
|---|---|---|
| Indigo | `#3B2BF5` | `web/src/styles/tokens.css:8` (`--mo-indigo`); `brand/logo/README.md` |
| Ink | `#0E0E14` | `tokens.css:14` (`--mo-ink`) |
| Paper | `#F3F3F8` | `tokens.css:17` (`--mo-paper`) |
| Wordmark face | **Outfit ExtraBold 800**, already outlined in the logo files | `brand/logo/README.md`; `web/src/styles/fonts.css:8` |
| App text face (customer skin, what users see) | **Archivo** (variable) + **IBM Plex Sans Arabic** for Arabic | `web/src/styles/customer.css:1-7, 28` (`--design-font`) |
| Landing text face | Archivo (headings use expanded width 125 %) + Plex Arabic | `landing/styles.css:23-24, 54` |
| Email text face | `'Outfit','Segoe UI',Arial` for titles, `'Segoe UI',Arial` for text (no web fonts load) | `C:\dev\erp-data\ops\email-templates\BRIEF.md` |

Reality check for builders: `tokens.css:71-72` still names IBM Plex Sans (UI) and Outfit (display), but `customer.css:28-31` overrides `--o-font`, `--mo-font-ui` and `--mo-font-display` with `--design-font` (Archivo) for every customer screen. Outfit therefore shows in the logo, emails, the assistant panel (`assistant/panel.css:121,210`) and the mascot (`mosaid/mascot.css:98`). Do not hard-code a font name in a component; read the token.

### 2.2 Logo

- Component: `web/src/shell/MosaidLogo.tsx`. It renders two images and `base.css:21-25` shows one: dark-ink file on light theme, white-word file on dark. Always pass `alt` from i18n (`auth:logo`).
- Files: `brand/logo/` (`mosaid_horizontal_color`, `..._white_on_indigo`, `..._white_on_dark`, `..._black`, `..._white`, `mosaid_stacked_color`, `mosaid_symbol_*`, app icons, favicons).
- Rules (`brand/logo/README.md`): clear space of one leg of the m; never stretch, rotate, recolour outside the palette, or add effects; **minimum width 96 px** on screen (25 mm in print).
- On white or paper use the colour logo; on indigo use `white_on_indigo`; on ink use `white_on_dark`.
- The symbol is a lowercase m whose last stroke is a speech-bubble tail ("you tell Mosaid, it gets done"). The speaker button in the picture layer reuses that squared-corner circle; nothing else uses that shape.
- Emails load the logo from `https://mosaid.ma/img/email/mosaid-logo-color.png` (white version on indigo).

### 2.3 Voice

One name per thing: every screen text takes its words from [web/src/i18n/GLOSSARY.md](web/src/i18n/GLOSSARY.md), and a test fails when a banned word comes back.

| | French | Arabic |
|---|---|---|
| Register | "vous", plain, short, kind | Moroccan standard Arabic, plain, same short sentences |
| Person | Speak to the user ("Vérifiez votre connexion") | Same, polite imperative |
| Never | jargon, English UI words, blame ("vous avez fait une erreur") | French words in the middle of a sentence when an Arabic word exists |
| Product names | Mosaid, **Mosaid IA** | Mosaid, **Mosaid IA** (Latin letters, see below) |

**The assistant is "Mosaid IA".** In Arabic text it stays in Latin letters: `تقترح Mosaid IA وأنت من يقرّر` (`web/src/i18n/ar/calc.json:49-50`). **Never "Said"** (old name; still in a few code comments, never in a string).

---

## 3. Tokens

Source of truth: `web/src/styles/tokens.css` (`--mo-*`, Mosaid-only screens). Copied screens read the `--o-*` maps: `web/src/styles/brand-map.css` (colours) and `odoo-metrics.css` (sizes). On customer screens `web/src/styles/customer.css` re-points both to `--design-*`. Components read `--o-*` / `--mo-*`, never a raw hex (a test in `styles.test.ts` greps for it).

Copies: `design/tokens.css` and `preview/tokens.css` are copies for design and the preview server (header of `tokens.css:2`).

### 3.1 Colour, light (`tokens.css`)

| Token | Value | Use | Line |
|---|---|---|---|
| `--mo-indigo` | #3B2BF5 | primary action, selection, links. White on it 7.37:1 | 8 |
| `--mo-indigo-hover` / `-press` | #2D1FD0 / #2217A3 | hover / pressed | 9-10 |
| `--mo-indigo-300` | #A49DFB | focus ring on dark surfaces | 11 |
| `--mo-indigo-100` / `-50` | #E7E5FE / #F3F2FF | selected row, info pill / hover wash | 12-13 |
| `--mo-ink` | #0E0E14 | text, navbar | 14 |
| `--mo-paper` | #F3F3F8 | app background | 17 |
| `--mo-surface` / `-2` | #FFFFFF / #F8F8FC | sheets, cards / table head, inset | 18-19 |
| `--mo-line` | #DADBE6 | dividers (decoration only, 1.38:1) | 20 |
| `--mo-line-strong` | #85879C | input and checkbox borders, 3.53:1 | 21 |
| `--mo-text-2` | #3E4052 | secondary text | 23 |
| `--mo-muted` | #5A5C70 | labels, meta (6.56:1 on white) | 24 |
| `--mo-subtle` | #6F7186 | placeholders only (4.79:1) | 25 |

### 3.2 Status: colour + shape (`tokens.css:31-60`)

| Meaning | Shape | Fill | Ink (text) | Background |
|---|---|---|---|---|
| done, paid, OK | circle | `--mo-ok` #0B7A4B | `--mo-ok-ink` #075E39 | `--mo-ok-bg` #DFF3E9 |
| watch, due soon | triangle | `--mo-warn` #D9480F (orange braise) | `--mo-warn-ink` #8A2B06 | `--mo-warn-bg` #FFE8DD |
| late, blocked, wrong | square | `--mo-danger` #C81E3A | `--mo-danger-ink` #9E1029 | `--mo-danger-bg` #FDE6EA |
| in progress, sent | loop | `--mo-info` = indigo | `--mo-info-ink` #2217A3 | `--mo-info-bg` #E7E5FE |
| draft | two-tone document | `--mo-draft` #B8B2FC | `--mo-draft-ink` = indigo-press #2217A3 | `--mo-draft-bg` = indigo-100 #E7E5FE + `--mo-draft-border` (1px dashed) |
| neutral tag | none | `--mo-neutral` #5A5C70 | `--mo-neutral-ink` #3E4052 | `--mo-neutral-bg` #ECECF2 |

- Component: `web/src/mosaid/Shape.tsx` (`<Shape s="ok|warn|danger|info|draft" />`, decorative, `aria-hidden`; the word beside it carries the meaning).
- 2026-12-14: owner replaced amber/yellow with orange braise + indigo draft. A draft shares the info tint: its dashed border and document shape tell it apart.
- Worst status wins when several apply: red, orange, indigo loop, draft, green.
- Orange text is always `--mo-warn-ink` (the fill is for shapes).
- **A state is never a solid block** on a customer screen. A row, card, banner, ribbon or calendar event that says OK, wrong or in progress takes a pale pair: `--o-color-tone-{ok,warn,danger,info}-{bg,ink}` (solid only outside the customer skin, `brand-map.css`). Small dots and legend swatches stay solid.
- **No one-sided coloured edge** (a thick bar on one side of a card or row). Tint the whole box or draw one hairline all round.
- Black fills are for the rail only. Window and panel headers (search, assistant, user menu) sit on the surface colour.
- A grey ring (`.mo-dot`) is **not** a status: it means "empty slot" (step to come, PIN try left).
- App tile hues (`tokens.css:62-68`): indigo, violet #7C3AED, blue #1D4ED8, teal #0E7490, pink #BE185D, slate #475569. None is a status colour.
- Pie slices (`views/graph/slices.ts`): the six app tile hues in five tints, 30 colours, 3:1 on the page in both themes. Bars and lines keep the one chart colour (`--o-color-chart`).
- A bar chart that compares things (customers, sellers, products) starts largest first; one over months, years or dates keeps time order. In the flat list, bars are thin, on a track, 60rem wide at most.

### 3.3 Colour, customer skin and dark (`customer.css`)

All customer screens (`html[data-customer]`) use these `--design-*` tokens; dark mode swaps them on `html[data-customer][data-theme='dark']`.

| Token | Light (`customer.css:10-20`) | Dark (`customer.css:125-143`) |
|---|---|---|
| `--design-ink` | #0e0e14 | #f6f5fb |
| `--design-muted` | #535467 | #c6c5d3 |
| `--design-page` | #f3f3f8 | #121119 |
| `--design-sheet` | #fff | #1d1c29 |
| `--design-inset` | #f8f8fc | #27263a |
| `--design-rule` (borders) | #dedee7 | #494858 |
| `--design-edge` (control borders) | #818396 | #9392a9 |
| `--design-accent` | #3b2bf5 | #a49dfb |
| `--design-on-accent` | #fff | #0e0e14 |
| `--design-selected` / `-ink` | #e7e5fe / #2217a3 | #30295e / #d7d3ff |
| status ink / bg (ok, warn, danger, draft) | as 3.2 | ok #9de7ba / #17382d; warn #ffb08a / #3a1a0d (fill #ff8a5b); danger #ffb4c0 / #482432; draft #a49dfb / #1b1846 (fill #2e2873) |

- Theme switch: `web/src/styles/appearance.ts` (saved choice `ui.theme`, else the system `prefers-color-scheme`); sets `html[data-theme]`. The light / dark choice is one item of the user menu at every width (`shell/Navbar.tsx` `ThemeMenuItem`), never a control of the top bar.
- Buttons are raised (Boss, 2026-12-31): a solid 3 px edge under the button (`--btn-edge`, `--btn-lift`), no gradient and no blur. A press moves the button down 2 px onto its edge; an open menu button or a switched-on one stays down; a disabled one lies flat. Links, tabs, filter chips, view switchers and fields have no edge: only what does something when pressed is raised. The edge is a shadow, so it takes no room: keep 4 px free under a button. Primary is solid `--mo-indigo` (`--mo-indigo-hover` on hover); secondary and light-primary are the sheet surface with a `--design-rule` border; danger is solid `--btn-danger`; link buttons are text only. The focus ring is `--o-focus` (`customer.css`, "Buttons are raised").
- `brand-map.css` still holds legacy measured colours (teal link `#017e84`, `#dc3545` danger). They only show on screens outside the customer skin. Do not copy them into new work.

### 3.4 Type scale (`tokens.css:79-94`)

| Token | Size | Use |
|---|---|---|
| `--mo-text-xs` | 12 | meta, column heads, pills |
| `--mo-text-sm` | 13 | secondary cells |
| `--mo-text-md` | **14** | body, cells, inputs, buttons |
| `--mo-text-lg` | 16 | breadcrumbs, card titles |
| `--mo-text-xl` | 20 | section titles, KPI numbers |
| `--mo-text-2xl` | 28 | record title |
| `--mo-touch-text-sm / md / lg` | 16 / **18** / 22 | owner and worker screens; nothing under 16 |
| `--mo-touch-num-md / lg` | 30 / 44 | tile numbers, pad keys / the one number a screen is about |

- Weights: 400 / 500 / 600 (`--mo-weight-*`), 700 display, 800 wordmark. Line height 1.2 titles, 1.45 body (`--mo-leading*`). Arabic line height 1.6 (`customer.css:150-153`).
- On a phone or coarse pointer the base becomes 15 px (`tokens.css:152-159`). iOS Safari gets a 16 px floor on typed fields so it does not zoom (`base.css:57-61`).
- No all-caps labels. No letter-spacing on Arabic. No italics in Arabic.
- Money and figures: `font-variant-numeric: tabular-nums` (`base.css:70-75`).

### 3.5 Spacing, radius, shadow, motion

| Group | Tokens | Line |
|---|---|---|
| Space (4 px grid) | `--mo-s-1..11` = 2, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64 | `tokens.css:97-98` |
| Radius | `--mo-r-xs` 4 (checkbox), `-sm` 6 (office buttons, inputs), `-md` 10 (cards, dropdowns), `-lg` 14 (sheet, dialog), `-xl` 24 (owner tiles), `-full` 999 | 101-106 |
| Customer radius | `--design-radius` 18, `--o-btn-radius` 8, `--o-btn-h` 36 | `customer.css:21, 109-110` |
| Shadow | `--mo-e-1` card, `--mo-e-2` dropdown, `--mo-e-3` dialog, `--mo-e-key` pressable bottom edge (owner tiles, keys) | 109-114 |
| Focus ring | `--mo-focus` (2 px gap + 2 px indigo), `--mo-focus-on-dark` (indigo-300), `--mo-focus-touch` (3 + 4 px) | 117-119 |
| Motion | `--mo-ease` cubic-bezier(.2,.7,.2,1), `--mo-fast` 120 ms, `--mo-slow` 240 ms | 122-124 |

- Offices sit on 1 px borders, not shadows. Shadows are only for things that float, plus the hard edge under a button (3.3). The customer skin sets dropdown, dialog and tile shadows to `none` (`customer.css:105-107`) and uses borders instead. 
- Motion answers an action (press, open, enter). Screen enter is a 240 ms fade, panels a 120 ms 4 px slide (`customer-motion.css:68-86`).

### 3.6 Density (`tokens.css:126-160`)

| | Office desktop | Phone or finger | Touch (`data-density="touch"`) |
|---|---|---|---|
| `--mo-control-h` | 34 | **44** | 56 |
| `--mo-row-h` | 40 | 52 | 72 |
| `--mo-tap-min` | 34 | **44** | 56 (never under 48) |
| `--mo-navbar-h` | 48 | 52 | 64 |
| `--mo-font-size` | 14 | 15 | 18 |
| `--mo-gutter` | 16 | 16 | 20 |

Phone density applies automatically on `(pointer: coarse), (max-width: 640px)`.

In the customer skin, control heights follow `--design-hit`: **44 px with a finger, 36 px with a mouse** on a computer (`(pointer: fine) and (width >= 64em)`, `customer.css`). Size a control with `var(--design-hit, 44px)`, never a fixed 44 px.

---

## 4. Layout

### 4.1 Breakpoints

| Name | Value | Source |
|---|---|---|
| Design phone width | **390 px** (shots are 390 x 844 at 2x) | `erp-data/reviews/shots-calculateur/NOTES.md` |
| Design desktop width | **1440 px** | same |
| `--mo-bp-phone` | 640 px (token; used by the density media query) | `tokens.css:137` |
| Component phone breakpoint | `width < 48em` (768 px), used by lists, forms, sticky action, buttons | `base.css:101`, `sticky-action.css:7`, `customer-layout.css:51,155,183` |
| `--mo-bp-chatter` | 1360 px: chatter sits beside the sheet above it, under it below | `tokens.css:138` |
| Landing | 760 px and 1100 px | `landing/styles.css:477,486` |

Between 640 and 768 px the density is "desktop" but the layout is "phone". Test both widths when you touch a list or form.

### 4.2 Phone rules

- **16 px gutter** (`--mo-gutter` = `--mo-s-5`), 20 px on touch density. Page content never touches the screen edge.
- **Tap targets 44 px minimum** (`--mo-tap-min`, `--design-hit: 44px`, `--o-calc-touch: 44px`). 56 px on owner and worker screens. A text link under 44 px high is a bug (QA #413: « Changer » was flagged).
- **One question per screen** for guided flows (Calculateur "Mesures": « Question n sur N »). Big question, big input, one primary button.
- **Sticky primary button on phone forms** (`web/src/views/form/sticky-action.css`): the form's first primary statusbar button is fixed to the bottom, 12 px (`0.75rem`) in from each side, min height 2.75rem (44 px), over a solid band with a top border, above `env(safe-area-inset-bottom)`. The assistant button rides above it. Other buttons stay in the sheet. Opt in with `data-sticky-action` on the form view.
- Stacked phone buttons keep `--mo-s-4` (12 px) between them (`base.css:92-105`). Never two primary buttons in one stack.
- Lists become cards (`views/list/phone-cards.css`, `data-phone-cards`); do not repeat the column label on every card (#397); the header sits on one row with the pager under the rows (#400); the view switcher becomes a menu (#394); KPI tiles scroll sideways or compact (#391).
- Kanban: one column per screen. Step bars must fit 390 px: the Calculateur bar is a 5-column grid (`apps/calculateur/calc.css:139-171`).
- Safe areas: `body` pads with `env(safe-area-inset-*)` (`base.css:31-38`).
- Phone first means the first screen holds the useful thing. If header plus step bar take a third of the screen, shrink them (QA #413 point 8).

### 4.3 Desktop rules

- **Controls are 36 px with a mouse**, 44 px with a finger (see 3.6). A record's bar is one line at 1280.
- Sheet max width 1140 px (`--mo-sheet-max`), chatter 400 px (`--mo-chatter-w`).
- Customer shell: floating rail on the start side (`--design-rail` 192 to 240 px, 72 px folded), `--design-gap` clamp(16px, 1.7vw, 24px) around everything, cards radius 18 (`customer.css:21-26`, `customer-layout.css`).
- **Top of a desktop screen** (>= 64em): 12 px inset, the trial bar on one line, a 56 px top bar (app and company names, search, Mosaid IA, activities, notices, user) and the path line under it (45 px). Keep it that short: a list's first row has to start high. Controls in the top bar are quiet (bordered, surface fill); the solid indigo button belongs to the page.
- **Rail**: Accueil first, then the groups of the Applications page (`shell/home-domains.ts`) under 12 px headings (`role="group"`), flat when there are 6 apps or fewer; folded, a thin line stands for each heading. Rows are 32 px with a mouse, 44 px with a finger; in a window under 1040 px high the mouse rows are 26 px, so a 1440 x 900 screen shows every app. The open app is scrolled into view.
- **One launcher for Mosaid IA**: the top bar's button. The floating button is drawn only where there is no top bar; nothing on desktop keeps room beside it.
- **Skip link**: « Aller au contenu » is the first Tab stop and focuses the page's one `<main>`. A screen inside the shell never renders a second `<main>`.
- Dense tables need a real label column. A label that wraps to 3 lines at 1440 px is too narrow (QA #413). Nothing may overprint another column.
- Text under 12 px is not allowed, 11 px was flagged in QA.
- Hover is a bonus only: hover lift is gated to `(hover: hover) and (pointer: fine)` (`customer-motion.css:6`).

#### Reading page (a saved document that is no longer edited)

Quotes, orders, invoices and other documents with a `document` definition (`views/bureau/RecordDesk.tsx`, `desk.css`).

- **A click in a list and the record's address show the same page.** A document that can still be edited (a draft) opens in the full form both ways. « Détails et historique » opens the full form (tabs, chatter).
- **Inside the app frame**, like any page: rail, top bar, path line, skip link, assistant button. No second Mosaid logo.
- The record title has the font and size of the form's title (`.o-sheet__title`). State marks (ribbon, badge, status chip) are the form's own.
- The list's neighbours are a panel beside the document from **80em (1280 px)**, with the list's own numbers and status marks. Below that it folds away; previous / next stay in the header. No list (opened by address): no panel.
- The phone keeps its full-screen page, opened from a list only.

---

## 5. Components

Class prefixes: `o-*` shared components (views, shell), `mo-*` Mosaid-only (auth, shapes, money), `design-*` customer shell, `o-calc-*` Calculateur. Each state below must exist before a screen ships: **loading, empty, error, disabled, and (for money) missing price.**

| Component | Use it when | Source | States and rules |
|---|---|---|---|
| **Button** `.o-btn` | any action | `views/states/states.css:107`; skin `customer.css:1280-1390` | `--primary` (one per screen area, solid indigo), `--secondary`, `--outline`, `--light-primary`, `--danger`. Height 44 with a finger, 36 with a mouse (`--o-btn-h`). Disabled = pale, and the reason is written next to it, not only implied (QA #413: « Faire le devis » blocked says why). Busy = stays same width |
| **Field** `.o-field__input` | typed value | `views/form/form.css:240-270` | rest = bottom hairline, hover darker, focus = full indigo border + ring, `aria-invalid="true"` = red border + message that says how to fix, read-only = no line. Always a visible label. Never rewrite what is typed (see 6.3) |
| **Many2One / date / file** | pick a record, a date, a file | `views/form/Many2One.tsx`, `DateInput.tsx`, `FilePicker.tsx` | open on tap, 44 px rows, show "no result" text |
| **Card** (`.design-*`, `.o-calc-card`, kanban card) | one thing = one card | `views/kanban/kanban.css:14`; `apps/accueil/accueil.css` | radius 10 to 18, 1 px border, picture first. Whole card is the link |
| **Page header** `ControlPanel` | the top of every list, record, settings page and board | `views/ControlPanel.tsx`, `controlpanel.css`, `views/bureau/bureau.css` | **One look in the customer build** (every app; the replica keeps the old one). One h1, Outfit 30 px (`--mo-touch-num-md`), at the start. On a computer: title, search, tools, then Nouveau at the far end, on one row (two rows under 64em). Nouveau is passed as `create` or `actions`, never put in `start` by a page, so reading and tab order match. When the empty state has its own primary button, the header one turns outline: one solid indigo per page top. On a phone: the same order on screen (title, then Nouveau, then the gear and the view button), the title at 20 px (`--mo-text-xl`) and 16 px from the edge with the page's contents on the same line (`--bureau-pad`; inside a card, `--bureau-inset`), on two lines when it is long, never cut, no white bar behind it; Nouveau stays first in the DOM (last block of `controlpanel.css`, `e2e/page-tops.spec.ts`) |
| **List** `.o-list` | many records, compare columns | `views/list/ListView.tsx`, `list.css`, `phone-cards.css` | In the customer build one card with hairlines, 48 px rows with a mouse (52 on phone), no inner cards or shadow. The name or number and one amount column are at 600, the rest 400; a heading and its values share one edge, only amounts and quantities at the end. Status chip last. A group row says words (« Rejeté (1) »), never the server's code: `groupLabel` in `views/list/group-label.ts`, for the kanban columns too. Empty, loading, filtered-empty, error all handled. On phone becomes cards |
| **Kanban** `.o-kanban`, `DragBoard` | work moves through stages | `views/kanban/KanbanView.tsx`, `dragboard.css` | column head = stage + count. A draggable card is a `role="group"`, never a button around links. A six-stage board fits 1920 px without sideways scroll and scrolls only inside itself below that. Dragging = lifted. Progress bar on the card (#401). Keyboard alternative to drag. Read-only cards keep their links focusable and omit the drag control. On boards with `touchHold`, swipe to scroll and hold to move a card. |
| **List summary** `ListSummary` | read totals for the current filters | `views/bureau/Bureau.tsx` | Use the server total for a permitted column. One line on a computer; HT and TTC are two figures of their own (nothing to unfold). Set `groupSumLabelKey` when the field has a different meaning in this view, such as estimated revenue in CRM. |
| **Form sheet + Statusbar** | one record | `views/form/FormView.tsx`, `Statusbar.tsx`, `form.css:100`, `formbar.css` | actions left (primary first), steps right. `aria-current="step"` on current step. All buttons disabled while an action runs. Phone: current step only, sticky primary |
| **Step bar (wizard)** `.o-calc-steps` | guided multi-step flow | `apps/calculateur/calc.css:139-171` | numbered discs, done = indigo outline + tick, label truncated with ellipsis; max 5 steps on 390 px |
| **Search + facets** | find and filter | `views/search/SearchBar.tsx`, `SearchPanel.tsx`, `search.css` | RTL fix in #399. Filter-empty state names the active filters and offers "show all" (`views/states/FilterEmpty.tsx`) |
| **View switcher / pager** | change view / page | `views/ViewSwitcher.tsx`, `Pager.tsx` | max two views on phone, as a menu |
| **Menu / dropdown** `.o-dropdown__menu` | secondary actions | `views/Dropdown.tsx` | the Calculateur line "⋯" menu replaced 3 text buttons per line (#413). Items 44 px on phone, closes on Esc and outside tap |
| **Dialog** `<Dialog>` | confirm, short form | `views/dialog/Dialog.tsx`, `dialog.css:17` | title + close, body, footer buttons (primary first). Focus goes in, Tab stays inside, Esc closes, focus returns. Money dialogs: plain fact, amount in DH, PIN inside. In a form, labels, fields, group titles and « add a line » links share one start edge; a value sits 12px or more inside its box |
| **Toast** `useToast()` | "it worked" or a plain refusal | `views/states/states.tsx:119-165`, `states.css:65-80` | `success(text)` green circle, `warning(text)` red square; 4 s (`TOAST_MS`); `role="status"` `aria-live="polite"`; close button with `aria-label`. Same verb as the button ("Envoyer" then "envoyé") |
| **Chip / badge** `.o-badge`, `StatusChip` | a status in a row or card | `apps/calculateur/ui.tsx:106-117`, `chips.css`; `.o-badge` `list.css:713` | shape + word, never colour alone. Use plain words: « Formule / Tarif / Modèle / Saisi » were flagged as jargon (QA #413). Devis and Factures chips: #404. Stock « Rupture » / « Bas »: #403 |
| **Loading** `<Loading rows>` | data not here yet | `views/states/states.tsx:10`, skeleton `states.css:47` | grey bars shaped like the content, `role="status" aria-busy`. Shimmer stops under reduced motion |
| **Empty state** `<Empty>` | no records yet | `views/states/states.tsx:30` | small drawing, one sentence saying what will appear, **one primary button that creates the first record**, optional secondary (« Importer depuis Excel »). Added everywhere in #396. Two quiet lines on the page, no card, at every width. A list with no text of its own says « Les éléments de la liste « X » apparaîtront ici. » (`list.emptyNamed`, from its own name), with Nouveau only for someone who may create. A search with no result says so (`list.noResult`) and offers to clear it. A filtered-empty is different: `ListEmpty` / `FilterEmpty` |
| **Error state** `<ErrorState>` | a read failed | `views/states/states.tsx:72`, keys `errors.*` in `i18n/*/common.json:38+` | `role="alert"`, red square, one plain sentence from `errorKey()` (network, forbidden, notFound, busy, plan locked...), the request reference, a « Réessayer » button. A failure that can pass by itself (no connection, server restarting, a screen's file that did not come) shows the turning loop shape instead of the red square and is read again without a click (`lib/recovery.ts`): `onRetry` must be a read, never a write. `ErrorBoundary` catches crashes, navbar stays usable |
| **PartError** | one small part of a screen failed (a picker, a hint list) | `apps/calculateur/ui.tsx:119-128` | one sentence in place (`calc:errors.loadPart`), `role="alert"`. **Never** a big red block saying the whole thing failed (QA #413 must-fix 1) |
| **AuthError** | sign-in and PIN screens | `auth/AuthCardFrame.tsx:44-50`, `auth.css:69-77` | `role="alert"`, danger ink, collapses when empty. Split sign-in screens start the box with a warning sign (#417). Wording comes from `auth.json`, never from the server code |
| **Auth card** `AuthCardFrame` | login, PIN, recovery | `auth/AuthCardFrame.tsx`, `auth.css` | logo, h1 title, buttons full width, language switch with globe icon and 44 px area (#417). One main path: the 12-digit code form is behind one quiet choice (#417) |
| **Amount strip** | money owed on a record | `apps/ventes/factures.due.tsx` | big amount due, due date, « En retard de N jours » chip (#406). Number in `<bdi>` |
| **Money** `<Money>` | any amount | `i18n/Money.tsx`, `i18n/format.ts:36` | always LTR isolated (`.mo-money`, `base.css:70`), tabular figures, never wraps inside the number; `wrapCurrency` wraps only between number and "DH" |
| **Missing-price dot** `.o-calc-dot` | a cost or price is not set | `apps/calculateur/calc.css:83-86, 374` | 12 px red dot + word « Prix manquant », red card border (4 px on the start side), input outlined red, button « Mettre le prix » |
| **Avatar** | a person in a list | Pointage (#402) | drawn initials, never a photo of a person (decision 2026-11-18) |
| **Progress bar** | step or stock progress on a card | `views/ProgressBar.tsx`, `progress-bar.css` | colour and number, not colour alone (#401) |

Component rules:
- **One primary button per area.** The primary is the next step of the workflow.
- **Destructive = quiet text last**, confirm dialog names the thing and the consequence.
- **Never a spinner page.** Skeletons for content, spinner inside a button only. The one exception is a page that failed and is being tried again by itself: the turning loop, with a sentence that says so.
- **Disabled is never the only explanation.** Say why, next to the control.
- **Icon-only buttons need `aria-label`** from i18n (`toastClose`, `appearance`).
- Reuse before you build: check `views/` and `shell/` first. A new shared component needs a state list (loading, empty, error, disabled) and FR + AR strings.

---

### Folded messages (`web/src/notes`, owner 2027-01-02)

Explanations, warnings and errors on signed-in screens sit behind a small mark that opens on tap. A script does it from the page, so a new screen gets it without any code. Write the sentence in the translations as usual.

| Mark | When |
|---|---|
| « i » | a full sentence the app wrote that explains something |
| « Attention » (orange) | a warning box, or why a button is switched off (`aria-describedby` on the button) |
| « Irréversible » (plum) | it cannot be undone (French and Arabic wording lists in `fold-notes.ts`; check a new one with its test) |
| « Erreur » (red) | an error box, or the text of a field marked wrong |

Written out always: questions, anything a person typed, headings, buttons, labels, table cells, « nothing yet » and other state lines, the trial and offline strips, sign-in, consent. To keep one more message written out, put `data-written` on it. The screen tests build with `--mode written` (no marks).

## 6. Arabic and RTL

### 6.1 Mirroring

| Mirror | Do not mirror |
|---|---|
| layout order, sidebar (goes to the right), breadcrumbs, step bar (starts at the right), statusbar arrows, back / next, chevrons (`.mo-mirror`, `base.css:107-110`), progress bars, button order (Suivant / Précédent swap) | digits, amounts, dates, phone numbers, ICE, the number pad, PIN dots, the logo, check marks, photos |

- **Logical properties only**: `margin-inline`, `padding-inline`, `inset-inline-start`, `inline-size`, `block-size`, `text-align: start/end`. stylelint forbids `left`, `right`, `margin-left` etc. (`.stylelintrc.json:5-8`). Landing does the same.
- `dir` and `lang` are set on `<html>` from `i18n/direction.ts` (`?lang=ar` or `?rtl=1` forces it for checks). Nothing else changes.
- Arabic font: IBM Plex Sans Arabic (`base.css:27-29`, `customer.css:150-153`), line height 1.6.
- Check every change with `?lang=ar` on phone and desktop. Look for: wrong-way icons, clipped text on the wrong edge, overflow.

### 6.2 Digits, money, Latin words

- **Western digits (0-9) only**, in French and in Arabic (decision 2026-12-05). No Arabic-Indic digits in output. `formatNumber2` and `formatMoney` produce the one format.
- **Money format:** number, non-breaking space, `DH`: `1 234,50 DH` (`i18n/format.ts:10, 36-39`). Group separator is a no-break space, U+00A0 (`GROUP` in `i18n/format.ts`, for amounts and counts; never the narrow U+202F, which is too thin to read on screen; typed or pasted input accepts both), minus is `-`. "MAD" only in data exports; typing DH or MAD both work.
- **In document lines** (read mode), receipts, supplier invoices, orders and chart axes and tooltips, an amount keeps the full format with `DH`, also under a column headed « Hors taxes ». A quantity has no needless decimals (`2`, `1,5`), the same on every document. Typed fields stay as typed.
- **Columns of document lines** are at least 12 px apart (`--mo-s-3` on each side of a cell), in French and Arabic.
- **`DH` and `Mosaid` stay in Latin letters inside Arabic.** They sit in an isolated LTR run (`<Money>`, `<bdi>`, `.mo-money`, `unicode-bidi: isolate`) so the sentence order does not scramble.
- Arrow or colon between two figures in Arabic scrambles unless each figure is its own isolated run. Put "old, then new" on **separate lines** (done in #413 for « Nouveaux prix dans vos achats »).
- Customer and product names in Latin script are data. Leave them.
- Dates: local format `dd/mm/yyyy` (never ISO on screen; #413; one exception, the Messages lists: today the time, this year `25/12`, another year in full). Long date uses `ar-MA` / `fr-MA`, Casablanca time zone (`format.ts:30-33`).

### 6.3 Do not rewrite what people type

Decision after #379 (fixes #366 / #374): inputs **keep exactly what is typed**. No live conversion of digits on each keystroke (it doubled text on Android Arabic keyboards while the IME composes). Normalise at **parse or submit time** (in the parser and the contract), or on blur for a bounded number field. Do not add `onChange` handlers that rewrite the value.

### 6.4 Units and plurals

- Units are translated: Arabic screens show وحدة، ساعة، جزافي، شخص، م² (not `voyage`, `forfait`, `pers.`, `j`, `h`, `u`). Keep `kg` and `m²` style symbols only where the Arabic file does.
- **Use i18next plural keys, never "(s)".** French: `_one` / `_other` (`calc.json:269-272`: « 1 prix manquant », « 2 lignes à corriger »). Arabic: `_one`, `_two`, `_few`, `_many` (+ `_other`) (`ar/calc.json:153-156, 274-276`: ثمن واحد ناقص، ثمنان ناقصان...).
- Check plural of units in quote lines (QA #413: « 120 pièce » should be « 120 pièces »).
- Every key exists in `fr` and `ar` with the same name (`web/src/i18n/fr|ar/<ns>.json`; a type check `keys.typecheck.ts` and `arabic.test.tsx` guard this). An untranslated key falls back to French, which is a visible bug on an Arabic screen.

---

### 6.5 Printed quote: which language wins (#444)

The regular quote PDF (Imprimer, Télécharger, and the PDF attached when a quote is e-mailed) prints in **one** language:

1. the customer's language, when it is Arabic (`customers.preferred_language`);
2. else the language of the session that asked (the web app sends `lang` in `POST /v1/documents/quote/:id/pdf`; e-mail: the language chosen for the message);
3. else French.

Why "Arabic wins" and not "set wins": the customer column is `NOT NULL DEFAULT 'fr'`, so a French value cannot be told from "never chosen". Treating it as a choice would print French in every Arabic session (the bug). The rule is `quoteLanguage()` in `api/src/pdf/routes.ts`. The Calculateur annex (#387) still reads the customer's language alone (French by default), so for a French-column customer in an Arabic session the annex can differ from the quote.

The Arabic page is **right to left**, built by mirroring the French boxes in `api/src/pdf/render.ts` (`PdfDoc.lang`): seller at the right, title, dates and buyer at the left, the designation column at the right edge and the amount column at the left. Arabic labels (`PDF_WORDS`, same wording as the annex and `ar/ventes.json`), **Western digits**, money in the usual `1 234,56 DH`, Arabic draft and cancelled marks. Delivery notes, orders, invoices and purchase documents stay French for now (their bytes are fixed by stored files).

## 7. Money and rights on screen

- **No right, no figure.** Hide the money from people without the right. Do not show it greyed out, blurred or as "***". Gate in the component with `usePermissions()` (`shell/context.tsx:42`) or the screen's `canPrice`-style flag (`apps/calculateur/compare.tsx:361`: `e.canPrice &&`). Hide the **menu entry**, the column, the sums and the panels that only make sense with money (Calculateur: Tarifs, Articles sans valeur, Listes de prix and Réglages are hidden from site-scoped people).
- The server also refuses (`calc.price` etc.). The UI hiding is a courtesy, not the security.
- A person without the right still sees **flags, never figures**: « Prix manquant » and « Sans valeur » show as flags with no amount (QA #413 "métreur money check": no DH anywhere on the 14x screens).
- Give the person a way forward instead of a dead end: the métreur gets « À chiffrer : envoyer au responsable » (creates one activity for the owner), then a green « Envoyé au responsable » confirmation. A sentence that says "the manager sets prices" appears **once** per screen (QA #413).
- **TTC is the amount to pay.** The headline figure on invoices, plans, renewal and payment emails is the TTC amount, labelled « Montant à régler (TTC) » (AR: شامل الضريبة). HT and TVA 20 % are two small lines under it. VAT is 20 % on RISMA invoices.
- **Amount due** strip on a posted invoice: big amount, due date, late chip (#406).
- **Missing price = red dot + word + red card border**, never a bare "0 DH" (QA #413: « Article sans coût (0 DH) » became « Prix manquant (article sans coût) »).
- Derived money shown to the client (quote, PDF) comes from the server. Never compute a price in a component, never send money figures to an AI.
- Sensitive money actions ask the PIN inside the dialog, one PIN lasts 60 minutes sliding, and only rare high-stakes operations ask at all (project rule: PIN must not be annoying).
- Payment rules shown to users: quarterly transfer, yearly 10-for-12, 10 days of grace, then read-only, data kept.

---

## 8. Writing rules

| Rule | Example |
|---|---|
| **Sentence case.** Capital on the first word and proper names only | « Nouveau calcul », not « Nouveau Calcul » |
| **Short.** One idea per sentence. One action per screen or email | « Cette ligne n'a pas de prix. » |
| **Button = verb, same verb in the toast** | « Envoyer » then « Envoyé au responsable » |
| **Errors say what happened AND how to fix it** | « Pas de connexion au serveur. Vérifiez votre connexion puis réessayez. » (`common.json:39`) |
| **Never a code, stack trace or blame** | not « Erreur 403 » but « Vous n'avez pas l'autorisation pour cette action. » |
| **Say what was kept** after a failure | « Rien n'a été supprimé. » (`common.json:40`) |
| **Plain words for money** | « Prix manquant », « Montant à régler (TTC) », not "coût null", not "PU HT" |
| **Plurals real** | « 1 prix manquant », never « prix manquant(s) » |
| **Say why a button is blocked**, next to it | pale « Faire le devis » + red reason under it |
| **No claim of certification, no CNDP mention** | the site and the app stay silent on certification and CNDP status. Do not write "conforme CNDP", "certifié", "homologué" |
| **No "Said"** | the assistant is Mosaid IA |
| **Contact** | WhatsApp **+212 660 904 166**; written `+212 6 60 90 41 66` in running text (`auth.json:49`); link `https://wa.me/212660904166`; email `contact@mosaid.ma` |
| **Currency** | `DH` in screens and PDFs, `MAD` only in exports |
| **Dates** | `dd/mm/yyyy`; never ISO on screen. One exception, the Messages lists: the time today, `25/12` this year, `dd/mm/yyyy` for another year |

French: "vous", formal and warm. Arabic: the same sentence, natural Moroccan standard Arabic, not word for word. Native review of Arabic goes to the owner of the product; give a review sheet, not a guess.

New strings: add the key to **both** `web/src/i18n/fr/<ns>.json` and `web/src/i18n/ar/<ns>.json`, same key. Namespaces match the app (`calc`, `ventes`, `compta`, `auth`, `common`, `shell`, ...).

---

## 9. Accessibility

| Topic | Rule | Source |
|---|---|---|
| Text contrast | 4.5:1 or better, all text pairs (lowest: placeholder 4.79, muted on paper 5.93, green text on white 5.39) | `tokens.css` comments; `design/DESIGN-SYSTEM.md` 6 |
| Graphics contrast | 3:1 for status shapes and control borders | `--mo-line-strong` 3.53:1; `--mo-warn` 3.88:1 |
| Not colour alone | status = colour + shape; current tab = underline + weight; selected = tick; error = icon + text; a link among words or in a table cell is underlined (`styles/base.css`) | `Shape.tsx` |
| Dark mode | the dark pairs keep 4.5:1; check any new colour in both themes | `customer.css:125-143` |
| Focus | always visible. `:focus-visible` sets `box-shadow: var(--o-focus)` and removes the outline. 2 px gap + 2 px indigo (customer skin: 2 + 5 px, accent colour). Landing: 3 px indigo outline, 2 px offset | `base.css:40-43`, `customer.css:104`, `landing/styles.css:56` |
| Never `outline: none` without a replacement ring | | |
| Targets | 44 px phone, 56 px touch, never under 48 on owner screens | 4.2 |
| Reduced motion | `prefers-reduced-motion: reduce` sets `--mo-fast` and `--mo-slow` to 0ms (`tokens.css:162-164`); enter animations only run under `no-preference` (`customer-motion.css:6`); skeleton shimmer stops (`states.css:62`); landing disables its animations (`landing/styles.css:632, 721`) |
| Keyboard | every action reachable by Tab; dialogs trap and return focus; Esc closes (`Dialog.tsx`); menus close on Esc |
| Screen readers | `role="alert"` for errors, `role="status"` for toasts and loading, `aria-busy` while loading, `aria-current="step"` on the current step, `aria-pressed` on toggles, `aria-expanded` on disclosure (#417), `aria-invalid` on bad fields. Icons that carry no meaning: `aria-hidden` |
| Icon-only controls | `aria-label` from i18n, in both languages |
| Screen-reader-only text | use it for a column header that would crowd the screen (Calculateur "Actions" header, #413); class `.sr-only` on landing |
| Zoom | never block it. Fields on iOS are 16 px so Safari does not zoom (`base.css:57`) |
| Language | `lang` and `dir` on `<html>`; Latin names inside Arabic can carry `dir="ltr"` |

---

## 10. Emails

Source: `C:\dev\erp-data\ops\email-templates\BRIEF.md`, `SAASFRAME-NOTES.md`, `CATALOGUE.md`, builder `_build/saasframe-build.mjs`. Nothing is sent or uploaded to Brevo without the owner's yes.

### 10.1 Rules (BRIEF.md)

| Item | Rule |
|---|---|
| Colours | indigo #3B2BF5 (line, buttons, numbers), ink #0E0E14 (text, footer), paper #F3F3F8 (info boxes), line #DADBE6 (borders), muted #5A5C70 (small text), white |
| Fonts | `'Outfit','Segoe UI',Arial,sans-serif` titles; `'Segoe UI',Arial,sans-serif` text; body 16 px, line height 1.6. No web fonts load |
| HTML | email-safe: **tables, inline styles, max width 600 px**, readable at phone width, no JS, no external CSS, no tracking pixels of ours |
| Variables | Brevo: `{{ params.NAME }}` (UPPERCASE). List every param in the area's `*-TRIGGERS.md` |
| Buttons | table cell with indigo background + link, **one per email**, full width on phone |
| Links | only `https://app.mosaid.ma`, `https://mosaid.ma`, `https://wa.me/212660904166`, or a `{{ params.X_URL }}` |
| Never in an email | password, PIN, full phone number, ICE, a customer's bank details. Activation = a link param only |
| Languages | one FR file and one AR file per template (`-fr.html`, `-ar.html`); AR has `<html lang="ar" dir="rtl">`, right-aligned text, **Western digits**, same layout |
| Tone | plain, short, "vous", one clear action. Subject 60 characters or fewer (FR and AR) |
| Footer | mosaid.ma link, WhatsApp +212 6 60 90 41 66, one line saying why they get it; marketing mail also carries `{{ unsubscribe }}` |
| Naming | "Mosaid IA", never "Said". Never mention CNDP or any certification |

### 10.2 The SaaSFrame layout (the 10 rebuilt on 2026-12-06)

These supersede the older "indigo header band + tagline" description in BRIEF.md.

- **Header:** a thin indigo top line, then the colour logo on white. No tagline band.
- **One title (h1) that says the point**: « Votre abonnement se termine dans 10 jours ».
- **One button.** `payment-received` links the invoice when there is one, else « Ouvrir Mosaid ».
- **Key facts in a soft box** (dates, amount, reference); steps as numbered discs.
- **Help strip in every card:** reply to the email or WhatsApp.
- **Plain footer outside the card:** mosaid.ma, WhatsApp, RISMA Technologies, why you get it; unsubscribe only on the weekly summary.
- **Hidden preheader line**; `color-scheme: light` meta so Apple Mail and Outlook do not invert; amounts, dates, codes and references isolated LTR in Arabic.
- **TTC rule:** the main figure is the amount to pay TTC (`MONTANT_TTC`), HT and TVA 20 % (`MONTANT_TVA`) as two small lines under it. `trial-ends-7d` shows no amount.
- **Overdue** says that after the grace date Mosaid becomes read-only and the data is kept.

| # | Template | Why it exists |
|---|---|---|
| 1 | `demo-received` | automatic FR + AR reply after a demo request (sibling of the live `demo-reply`) |
| 2 | `account-activation` | the activation link (7 days, single use) |
| 3 | `welcome-first-login` | once, after first setup |
| 4 | `trial-ends-7d` | trial reminder, no amount |
| 5 | `renewal-reminder` | 10 and 3 days before paid-until, TTC amount |
| 6 | `payment-received` | transfer recorded, TTC amount, invoice link |
| 7 | `payment-overdue` | 3 and 10 days after paid-until, read-only warning |
| 8 | `password-reset` | reset link |
| 9 | `team-invite` | invite a colleague |
| 10 | `owner-weekly-summary` | big numbers in rows, one button, unsubscribe |

The other catalogue templates (trial-day3-tips, trial-ends-1d, trial-readonly, trial-lock-7d, plan-changed, plan-chosen-transfer, recovery-code, ...) still use the older layout until rebuilt. `demo-reply` is live and was left untouched.

Preview at 375 / 390 and 600 / 680 px, FR and AR, before handing over. Previews: `C:\dev\erp-data\reviews\shots-emails-saasframe\`.

---

## 11. Do and Don't

Examples come from the screenshot reviews of the Calculateur (`erp-data/reviews/shots-calculateur/NOTES.md`, `qa-413-shots-2026-12-06.md`) and the polish PRs.

### 11.1 Worked examples (what a good polish PR looks like)

| PR | Lesson |
|---|---|
| #391-#406 (SaaSFrame polish of 15 screens: Achats KPIs, phone list header, phone view switcher, calculateur tile pictures, empty states with buttons, phone cards, chips, RTL search, progress bars, initials avatars, stock chips, sticky main action, amount-due strip) | one small PR per screen problem, each with shots in FR + AR, phone + desktop |
| #413 Calculateur polish | pictures on every kind, labelled big figures instead of bare boxes, one question per screen, step bar that fits 390 px, huge price + margin slider, jargon behind « Plus d'options », Arabic units, real plurals, local dates, a way forward for the métreur |
| #417 sign-in | improve, do not redesign: one main path, one help zone, warning sign on the error box, globe before the language name. UI only, no auth logic touched, wording of errors unchanged, new tests for the new disclosure |

### 11.2 Do

| Do | Example |
|---|---|
| Put a picture on every tile and card | "no pictures: tiles were empty grey squares" became one icon per line kind (#413) |
| Label every figure | « Quantité » and « Coût » as labelled big figures, not an unlabeled box under a tiny badge |
| Make the main number huge | Résultat: price very large with a traffic-light word; cost and margin smaller |
| Show a missing price as a real thing | 12 px red dot + « Prix manquant » + red card + « Mettre le prix » |
| Collapse expert options | coefficient, mode, exact rate, rounding behind « Plus d'options » |
| Say why a button is blocked | pale « Faire le devis » with the red reason right under it |
| Give the limited role a next step | « À chiffrer : envoyer au responsable », then « Envoyé au responsable » |
| One "⋯" menu per row instead of 3 text buttons | prevents overprint at 1440 px and wrong taps |
| Gap between a dark info box and the next primary button | « Tout appliquer » readable, with space before « Faire le devis » |
| Use real plurals and local dates | « 1 prix manquant »; « 30/11/2026 » |
| Put Arabic units in Arabic and keep `DH` Latin in an isolated run | وحدة، ساعة، م²; `120,00 DH` |
| Test FR and AR, phone and desktop, light and dark | the shots list in the PR |
| Keep a failure local | PartError, one sentence in place |

### 11.3 Don't

| Don't | Why (seen in review) |
|---|---|
| A big red error block for a small failed part | « Le calcul n'a pas pu être chargé » appeared inside the purchases picker while the calculation was open (cause: a missing shot mock; fix: picker failures use PartError) |
| A select or box that cuts its text | « Caché (ré » cut off; Marge box showing « 20 » without « % » (QA #413 must-fix 2). Widen it, or stack label over field; add the unit as a suffix |
| Three text-only buttons under each line | ~30 px high, no button look, "Enlever" next to the others invites a wrong tap |
| Overprinted columns | « Actions » over « Coût » at 1440 px, header cut, in FR and AR |
| Text buttons that do not look like buttons | « Autres métiers », the Ventes entry bar, « Changer » (under 44 px) |
| Jargon pills | « Formule / Tarif / Modèle / Saisi » mean nothing to a non-reader |
| "0 DH" for a missing price | say « Prix manquant » |
| "(s)" plurals and "0 ligne" noise | « 1 prix manquant(s), 0 ligne(s) à corriger » |
| ISO dates on screen | « Saisi le 2026-11-02 » |
| French leaking into Arabic screens | units `voyage`, `forfait`, `pers.`; Base de prix labels in French although the Arabic label exists |
| Arrow or colon between two figures in Arabic | « 9,80 DH → : IPE 200 » scrambles. Put each figure on its own line |
| Repeat the same label on every row | « Base de prix Mosaid » four times; column label on every phone card (#397) |
| Pre-fill a search box with a value that hides results | « Profilé » in Base de prix |
| Light text on a light box | « Tout appliquer » was nearly unreadable |
| Show the same sentence twice | « Les prix et la marge sont faits par le responsable. » on desktop |
| Show money to a role without the right | not even greyed out |
| Rewrite input while typing | broke Android Arabic keyboards (#379) |
| Green or red as decoration | they mean status only |
| Hard-code `left`, `right`, a hex colour or a font name | logical properties and tokens only |
| Say "Said", "CNDP", or "certified" | see 2.3 and 8 |
| Redesign when asked to polish | "Improve, no redesign" (#417) |

---

## 12. Design standard

Design reviews are judged against these lines. Each is true or false on a screen.

1. In a list, one amount column and the record's name or number are at 600; every other cell is 400.
2. A heading and its values share one edge. Only amounts and quantities are at the end.
3. A one-line list row is 48 px with a mouse. A table is one card, without inner cards or shadow.
4. With a mouse, controls in one row have one height, 36 px. With a finger, 44.
5. One solid indigo button per area; buttons are raised and go down when pressed (3.3).
6. Indigo means action, link or selection. It is never a decoration, an edge or a block background.
7. Red, orange, green mean a state, as chip, text or pale notice; never a solid block.
8. A card never holds another card with border or shadow. Inside a card, use space or a hairline.
9. Shadows only on what floats: menu, dialog, sticky bar.
10. On a record or a document, the two largest texts are its name or number and its main amount. Section titles are at most 20 px.
11. A record's bar is one line at 1280 for a 30-letter name.
12. Space between blocks of a page is constant (24 px); between label and value 4 px; between fields 16 to 20 px.
13. Page content starts and ends on the same vertical lines as the list pages, or stops at 1400 px.
14. The same object (filter, smart button, avatar, empty state, notice) has one look in every app.
15. Arabic: same hierarchy, titles at 600, every start edge on the right, also for Latin names. Dark: neutral surfaces, the only strong purple is action and selection.

---

## 13. Before you open a UI PR

- [ ] Used tokens only (no hex, no font name, no `left` / `right`).
- [ ] Phone 390 px and desktop 1440 px both checked; 768 px edge checked for lists and forms.
- [ ] FR and AR strings added under the same key; plural keys, no "(s)".
- [ ] Arabic screen looked at: mirrored, digits Western, `DH` and `Mosaid` Latin, no scrambled arrows.
- [ ] Loading, empty, error, disabled (and missing price) states exist.
- [ ] Tap targets 44 px or more with a finger, controls 36 px with a mouse; focus ring visible; icon-only buttons labelled.
- [ ] Money hidden (not greyed) from people without the right; TTC is the amount to pay.
- [ ] No input value rewritten while typing.
- [ ] Dark theme looked at if you added a colour.
- [ ] Screenshots in the PR description (FR + AR, phone + desktop), opened and checked by eye.
- [ ] This file updated if you changed a token, a shared component or a rule.

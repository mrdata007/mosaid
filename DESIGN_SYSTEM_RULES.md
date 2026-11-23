# Mosaid Design System Rules (Visual Polish Standard)

Refinements, not a redesign: preserve Mosaid's customer theme (`html[data-customer]`), layout architecture, and existing shared components while fixing visual inconsistencies, mobile (375px) ergonomics, and Arabic RTL polish.

## Brand & Tokens

- **Primary action / accent:** `#3B2BF5` (`--mo-indigo` / `--design-accent`), hover `#2D1FD0`, pressed/text-on-tint `#2217A3` (`--design-selected-ink`), tint `#E7E5FE` (`--design-selected`).
- **Ink / primary text:** `#0E0E14` (`--mo-ink` / `--design-ink`), muted `#535467` (`--design-muted`), page background `#F3F3F8` (`--design-page`), card/sheet surface `#FFFFFF` (`--design-sheet`), inset `#F8F8FC` (`--design-inset`).
- **Borders:** subtle hairline `#DEDEE7` (`--design-rule`) for cards/dividers; stronger `#818396` (`--design-edge`) for input borders, checkboxes, and controls (>= 3:1 contrast).
- **Typography:** `Outfit` 700/800 for brand titles and KPI/record numerals; `IBM Plex Sans` / `Archivo` for Latin UI; `IBM Plex Sans Arabic` (line-height `1.6`, no italics, no letter-spacing) for Arabic (`:lang(ar)`).
- **Dark theme:** all new rules must respect `html[data-customer][data-theme='dark']` using `--design-*` and `--mo-*` semantic tokens (never hard-coded light hex backgrounds on dark surfaces).

## 1. Layout & Spacing

- **Strict 4/8px spacing grid:** use `--mo-s-1` (2px), `--mo-s-2` (4px), `--mo-s-3` (8px), `--mo-s-4` (12px), `--mo-s-5` (16px), `--mo-s-6` (20px), `--mo-s-7` (24px), `--mo-s-8` (32px).
- **Consistent page header height:** `.design-header` (`min-block-size: 64px` desktop, `52px` mobile) and `.o-cp` control panel (`padding-block: 12px` desktop, `8px` mobile) align cleanly without crowding or vertical jitter.
- **Uniform card padding:** `--mo-s-4` (12px) on mobile, `--mo-s-5` (16px) / `var(--design-pad)` on desktop; consistent border radius (`--design-card-radius: 12px` for cards/tables, `--design-radius: 18px` for primary sheets/panels, `--o-btn-radius: 8px` for buttons/inputs).
- **Clean separation between filter bars and tables:** `.o-cp` has a clean bottom margin/border separating it from `.o-list__scroll` or `.o-content` cards, with horizontal padding aligned to the workspace gutter.
- **No horizontal overflow:** zero unintended `scrollWidth > clientWidth` on the viewport at `1440x900`, `1024x768`, and `375x812` in both FR and AR.

## 2. Data Tables & Mobile Lists

- **Alignment:**
  - Text, names, IDs, dates: `text-align: start` (left in FR, right in AR).
  - Money, quantities, counts (`[data-num]`): `text-align: end`, `font-variant-numeric: tabular-nums`, `white-space: nowrap`, isolated LTR for figures (`<bdi dir="ltr">` / `.mo-money`).
  - Status badges (`.o-list td:has(.o-badge)`, status columns): centered (`text-align: center`) with consistent pill sizing.
- **No header wrapping collisions:** `white-space: nowrap` on table headers (`th`), IDs, dates, and amounts; clean ellipsis or sensible column min-widths so headers never stack/overlap.
- **Sticky headers on long lists:** `thead th` uses `position: sticky; inset-block-start: 0; z-index: 2; background: var(--design-inset);` inside `.o-list__scroll`.
- **Real empty & loading states:** use shared `<Empty />` / `<Loading />` / `.o-list-empty` cards with clear copy and action cue.
- **Phone (`width < 48em`, e.g. `375x812`):** data tables inside `.o-list__scroll` transform into clean stacked cards (each row is a bordered white card showing primary title/reference + amount on top, client/meta + status badge below, with 44px tap targets) instead of cramped horizontally-clipped tables.

## 3. Forms & Modals

- **Responsive field grid:** 2-column field grid (`.o-sheet__groups`) on desktop (`>= 48em`), collapsing cleanly to 1 column on smaller screens (`< 48em`) with stacked label-above-input on phone (`375px`).
- **Clear labels & visible input borders:** editable `.o-field__input`, `.o-m2o__input`, `.o-date__input`, `.o-lines__input`, and modal inputs always show a subtle visible border (`1px solid var(--design-rule)` / `var(--design-edge)` at rest, `--design-accent` on focus) instead of invisible borderless fields.
- **Visible focus rings:** `outline: 3px solid var(--design-accent); outline-offset: 2px;` (or `--o-focus`) on all interactive controls, inputs, buttons, links, tabs.
- **Stable inline validation:** validation messages reserve or render cleanly below inputs without jumping sibling columns; errors use `--mo-danger-ink` + `--mo-danger-bg` tint.
- **Button hierarchy:** one filled primary button (`.o-btn--primary`) per view/dialog; dialog footers place Cancel (ghost/secondary) at start and Save/Confirm (solid primary) at end.

## 4. Visual Polish, Contrast & Arabic RTL

- **No neon gradients or random shadows:** keep surfaces crisp on 1px `--design-rule` borders; remove harsh neon glows or mismatched shadows; unify icon sizes (`16px`/`18px` inline, `20px` toolbar).
- **Tabular numerals & one money formatter:** `font-variant-numeric: tabular-nums` on every money, percentage, quantity, and stock figure. Always use `formatMoney` / `<Money />` (`7 788,00 DH` — narrow no-break space grouping, comma decimal, `DH`, never `MAD`).
- **Semantic status pills:** `.o-badge[data-s]` always pairs semantic background + high-contrast ink + Mosaid status shape (`ok` green circle, `warn` amber triangle, `danger` red square, `info` indigo loop, `draft` yellow-orange document with dashed border).
- **WCAG AA contrast:** >= 4.5:1 for text, >= 3:1 for UI borders and graphical indicators.
- **44x44px tap targets:** every tappable button, link, checkbox wrapper, tab, and close button meets `>= 44x44px` on phone (`width < 48em`).
- **Arabic RTL (`dir="rtl"`):**
  - 100% logical CSS (`inline-start`, `inline-end`, `block-start`, `block-end`; zero physical `left`/`right`).
  - Isolate numbers, money, phone numbers, dates, percentages, and document codes with `<bdi dir="ltr">` (or `dir="ltr"` on `.mo-money`).
  - Mirror directional chevrons/arrows and statusbar steps; keep digits, logos, checkmarks, and number pads LTR.

## Engineering Guardrails (Mosaid Repo Tests & Lint)

- Keep `web/src/styles/tokens.css` byte-identical to `design/tokens.css`.
- Do NOT put raw `px` or colour literals in `web/src/views/**/*.css` or `web/src/shell/**/*.css` (stylelint rule). Put customer-theme overrides in `web/src/styles/customer.css` / `web/src/styles/customer-layout.css` (scoped under `[data-customer]`).
- Do NOT reference `--mo-nav-*`, `--mo-(ok|warn|danger|info|draft|neutral)*`, `--mo-e-*`, or `--mo-focus-on-dark` directly inside `web/src/views/`, `web/src/shell/`, or `web/src/apps/` (enforced by `styles.test.ts`).
- Do NOT add literal user-facing strings in JSX or `aria-label`/`title`/`placeholder`/`alt` attributes (enforced by `oxlint` + `lint-rules.test.ts`).
- NEVER change API calls, query keys, form field names, validation logic, money/VAT math, or submit handlers.

## Gold Standard Reference Screens

1. **List Screen Gold Standard — `SCREEN-001: Ventes > Factures (/a/ventes/factures)`**
   - Source files: `web/src/apps/ventes/factures.list.ts`, `web/src/apps/ventes/factures.new.tsx`, `web/src/apps/ventes/factures.css`, `web/src/views/list/ListView.tsx`, `web/src/views/list/ListTable.tsx`, `web/src/views/list/list.css`, `web/src/styles/customer.css`.
   - Reference pattern: sticky table header, crisp card frame around table, right-aligned tabular money columns, centered status pills with shapes, nowrap headers/dates/IDs, phone stacked cards at `<= 48em` showing document number + total + customer + status pills, clean modal dialog (`NewInvoiceDialog`) with visible borders and clear primary/secondary footer hierarchy.

2. **Form Screen Gold Standard — `SCREEN-002: Ventes > Facture Form (/a/ventes/factures/:recordId)`**
   - Source files: `web/src/apps/ventes/factures.form.ts`, `web/src/apps/ventes/factures.avoir.tsx`, `web/src/apps/ventes/factures.exemption.tsx`, `web/src/views/form/FormView.tsx`, `web/src/views/form/LinesEditor.tsx`, `web/src/views/form/Statusbar.tsx`, `web/src/views/form/form.css`, `web/src/styles/customer.css`.
   - Reference pattern: clean statusbar + action buttons (one filled primary CTA), crisp sheet padding and Outfit record title, 2-column desktop / 1-column mobile field grid with visible input borders and clear focus rings, tabular-nums line items & totals block, responsive mobile lines layout, clean chatter separation, and RTL-safe bidi isolation.

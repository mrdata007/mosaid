# Plan: pricing page "Tarifs" (tarifs.html + ar-tarifs.html)

Written 2026-11-21 on `claude/landing-tarifs`. Design plan only; a builder implements it as written.
Content source: `docs/business/grille-tarifaire-2026-11-21.md` at commit e117fcaa (the corrected grid).
Design source: `landing/styles.css`, `landing/index.html`, `landing/PLAN-rillet-match.md`.

**Update 2026-12-13 (owner's billing terms):** payment by bank transfer only, in advance, quarterly (897 / 2 397 / 4 497 DH HT) or yearly (2 990 / 7 990 / 14 990 DH HT, 2 months free); no monthly payment, no cheque, no card. Mandatory one-time setup fee ("mise en service" / مصاريف الانطلاق) 990 / 1 990 / 3 990 DH HT on the first paid invoice, never during the trial, offered with the yearly plan; it covers opening the company, importing the data and one training session. The old "free if you import yourself, or 1 500 DH HT" rule is gone. The toggle is now Trimestriel / Annuel (default Trimestriel); the headline stays the monthly figure and is no longer toggled. Rows below updated to match.

## 0. Rules the builder must not break

1. Every price carries "HT" (FR) or "دون احتساب الرسوم" (AR) next to it. The page says VAT is added on the invoice. **No VAT rate is printed** (the grid says "20 % expected, to be checked with the accountant"; see "Your calls").
2. The app is **French only** today. Arabic screens are "à venir". There is **no phone app**; it runs in the phone browser. The Arabic page is written in Arabic but says the app is in French.
3. Trial: 30 days full access, no card; then 30 days read-only; then locked; data kept.
4. Never on these two pages, in body, nav, footer or meta: WhatsApp, voice / darija voice, accounting / general ledger / accountant export, automatic tender feed, online card payment, iPhone or Android app, costs, margins, break-even, AI budget cap in USD, accountant-partner offer, reading-accuracy percentages.
5. Wording fixed by the grid: "suivi des impayés et relevés clients" (never "relances"); the AI connector "prépare des devis brouillons" and is "activé entreprise par entreprise"; tender recommendations are tagged "pilote".
6. All copy is in sections 6 and 7. The builder writes no copy. French: non-breaking space before `: ; ? !` and inside « »; narrow no-break space (`&#8239;`) as thousands separator (2&#8239;990).
7. No new font, no library, no tracking, no request to another host. No JavaScript is needed for this page beyond the existing `main.js` and `form.js`.

## 1. What works on other pricing pages (layout research, 2026-11-21)

Read one page at a time as text: Pennylane (`/fr/tarifs`), Odoo (`/fr_FR/pricing`), Qonto (`/fr/pricing`), Sellsy (`go.sellsy.com/tarifs`), Zoho Books (`/books/pricing`), QuickBooks France (`/fr/les-offres-quickbooks-vers2/`). Axonaut's pricing URL returned 404. **Rillet has no pricing page**: `rillet.com/pricing` shows the "talk to sales" page. Phone layouts could not be observed (text extraction only); the phone design below is my own.

- **Order is the same everywhere:** short hero, billing toggle, plan cards in one row, comparison table, FAQ, closing CTA. We follow it.
- **Three cards in a row** (Odoo, Sellsy, QuickBooks, Qonto per audience) read best. Six (Zoho) is too many.
- **Toggle:** two options side by side, with the saving on the yearly option as a small label (Sellsy: two months saved; Zoho: a "save" tag). Qonto shows the yearly total under the monthly price. We do both: toggle plus an always-visible second line.
- **Tax:** the French pages put "HT" right after the amount on every card (Pennylane, Sellsy, Qonto, QuickBooks). Zoho only has a footnote; that is weaker. We put HT beside every amount and one sentence about VAT.
- **Highlighted plan:** always the middle card, marked by a small label above the name ("Populaire", "Le + populaire"). Label plus a coloured outline is enough; no size change.
- **Cumulative lists:** higher plans start with "the plan below, plus:" and list only what is added (Pennylane, Sellsy, Zoho). Keeps cards short.
- **Capacity near the price:** user count sits directly under the price (Pennylane, QuickBooks). We put logins and AI documents there.
- **Comparison table:** plan columns with the price repeated in the header, rows under group headings, check / dash / short value (Pennylane, Sellsy, Qonto, QuickBooks). Qonto collapses groups; ours is short enough (17 rows) to stay open.
- **Add-ons:** a separate small block after the plans with unit and price (Zoho, Qonto). Same for our extra documents and setup.
- **FAQ:** 6 to 8 questions (Pennylane 7, Qonto 8, QuickBooks 6); 13 to 15 (Odoo, Zoho) is too long. Ours has 8.
- **Trial CTA:** on every card, in the table and in the closing band, with the "no commitment" line right under the button (Qonto, QuickBooks).
- **Avoided:** struck-through promotional prices, footnote asterisks, savings calculators, customer logos and testimonials (we have none).

## 2. Decisions

- **Highlighted plan: Pro.** The grid says to sell to construction firms and wholesalers first, and both live in Pro (chantiers, pointage, négoce). Marchés is sold as a pilot, so it should not be the default pick; Atelier does not cover costs.
- **Default toggle state: quarterly** (updated 2026-12-13; was monthly). It is the no-JavaScript state and the lowest commitment. Yearly is one click away and its price is always visible in small text.
- **The toggle needs no JavaScript.** Two radio buttons plus CSS `:has()`. Browsers without `:has()` hide the toggle and show monthly with the yearly line.
- **New stylesheet `landing/tarifs.css`**, loaded after `styles.css` on the two new pages only, so the home page stays as light as it is. No new JS file.
- **Card order on phone:** Atelier, Pro, Marchés (same as desktop and as the table columns).
- **Plan names stay in Latin letters on the Arabic page** (Atelier, Pro, Marchés are product names that will appear on invoices), each with an Arabic line under it.
- **The trial button opens the existing contact dialog** (`href="demo.html" data-demo`). Only its intro sentence changes on these pages (section 6.10).

## 3. Files

| File | Action |
|---|---|
| `landing/tarifs.html` | New. `<html lang="fr" dir="ltr">`. |
| `landing/ar-tarifs.html` | New. `<html lang="ar" dir="rtl">`. |
| `landing/tarifs.css` | New. All classes below. Logical properties only (`inline-start`, `padding-inline`, `text-align: start`). |
| `landing/index.html`, `landing/ar.html` | Add the "Tarifs" link in three places (section 8). Nothing else. |
| `landing/README.md` | Add the three new files to the file list and to the deploy list. |
| `landing/styles.css`, `main.js`, `form.js` | Not changed. |

`<head>` of the new pages: copy `index.html` lines 4–22 (or `ar.html`), then change title, description, canonical, hreflang, og tags (section 9) and add `<link rel="stylesheet" href="tarifs.css">` after `styles.css`. Keep the Archivo preload. Copy the SVG sprite, skip link, `<header class="nav">`, `.mpanel`, `<footer>` and `<dialog class="demo">` from the matching home page, with the changes in section 8.

## 4. Page structure and layout

Sizes are given as **1440 px / 390 px**. Tokens resolve to: `--gutter` 52 / 24, `--sec` 89 / 48, `--r-m` 22 / 16, `--r-s` 11 / 8, `--h2` 52 / 36, `--h3` 22 / 20. Content width is 1336 / 342. No shadows on cards; 1 px `var(--border)` borders. Colours only from existing tokens. Phone rules go in `@media (max-width: 760px)`, like `styles.css`.

```
<main id="main">
  <div class="tarifs" id="formules">        ← wraps A, B, C, D so one toggle drives every price
    A. section.tf-hero      (ground)        H1, lead, toggle
    B. section.tf-plans     (ground)        3 plan cards + reassurance line
    C. section.sec.tf-compare (white)       comparison table
  </div>
  D. section.tf-trial       (deep band)     the trial in 3 steps
  E. section.sec.tf-extras  (white)         4 extras / terms cards
  F. section.sec.tf-faq     (white)         8 questions
  G. section.end > .final   (existing)      closing CTA
</main>
<footer class="foot">…
```

Set `content-visibility: visible` on `.tf-compare` (the sticky table header and in-page anchors misbehave with the `auto` value that `.sec` gets from `styles.css`).

### A. Hero (`.tf-hero`)

- Background `var(--ground)`. Padding-top `calc(var(--nav-h) + 84px)` / `calc(var(--nav-h) + 62px)` (clears the fixed nav with its announcement bar). Padding-bottom 0. Text centred. Not sticky, no scroll effect, no texture.
- Order, top to bottom, inside `.wrap`:
  1. `.badge` (existing class, 40 px pill, white, with `img/mosaid_symbol_color.svg` 24 px). On phone the existing rule drops it to 12 px text.
  2. `h1.tf-h1`: margin-top 28 / 22. `font: 800 clamp(40px, 5vw, 72px)/.92 var(--head)`, `font-stretch: var(--wide)`, `letter-spacing: -0.75px`, uppercase, `text-wrap: balance`, max-width 1000 px, centred. 72 px on one line at 1440; 40 px on three lines at 390.
  3. `p.tf-lead`: margin-top 24 / 18; max-width 640 px centred; `font-size: clamp(18px, 1.53vw, 22px)`; line-height 1.35; colour `var(--ink)`.
  4. Toggle `fieldset.bill`: margin-top 34 / 26.
  5. `p.tf-ht`: margin-top 14; 14 px / 1.5; colour `var(--text-2)`.
- Gap from the HT line to the cards: 44 / 30 (padding-top of `.tf-plans`).

**The toggle (`fieldset.bill`)**

```html
<fieldset class="bill">
  <legend class="sr-only">Période de facturation</legend>
  <label><input class="sr-only" type="radio" name="bill" id="bill-m" value="m" checked><span>Mensuel</span></label>
  <label><input class="sr-only" type="radio" name="bill" id="bill-y" value="y"><span>Annuel <b class="bill__tag">2 mois offerts</b></span></label>
</fieldset>
```

- A native radio group: Tab reaches it once, arrow keys switch, the legend names it. No ARIA needed.
- Fieldset: `display: inline-flex`, gap 4 px, padding 4 px, margin 0, border 1 px `var(--border)`, background #fff, radius `calc(var(--r-s) + 4px)`.
- Each `label > span`: `display: inline-flex; align-items: center; gap: 8px`, min-height 44 px, padding 0 18 px / 0 12 px, radius `var(--r-s)`, `font: 500 15px/1.2 var(--body)`, cursor pointer, `transition: background-color .2s ease, color .2s ease`.
- Checked (`input:checked + span`): background `var(--ink)`, colour #fff. Unchecked hover: background `var(--paper)`.
- Focus (`input:focus-visible + span`): `outline: 3px solid var(--indigo); outline-offset: 2px`.
- `.bill__tag`: 12 px / 600, padding 3 px 8 px, radius 999 px, background `var(--indigo-100)`, colour `var(--indigo-press)` (same in both states), `white-space: nowrap`. At 390 px the fieldset is about 290 px wide and fits.
- **What changes:** every price block holds two versions, `.is-m` and `.is-y` (cards, table header). CSS:

```css
.is-y { display: none; }
.tarifs:has(#bill-y:checked) .is-m { display: none; }
.tarifs:has(#bill-y:checked) .is-y { display: revert; }
@supports not selector(:has(a)) { .bill { display: none; } }
```

- `display: none` also hides the inactive version from screen readers, so only one price is read.
- **Default and fallback:** monthly is checked in the HTML. Without `:has()` (and with CSS off) the reader sees the monthly price plus the small line "ou 2 990 DH HT par an", which is in the `.is-m` block. JavaScript plays no part.
- The state is not stored; a reload returns to monthly.

### B. Plan cards (`.tf-plans`)

- Background `var(--ground)`. Padding 44px 0 `var(--sec)` / 30px 0 48px. Holds an `<h2 class="sr-only">` (copy in 6.2).
- Grid `.plans`: `grid-template-columns: repeat(3, 1fr)`, gap `clamp(24px, 2.56vw, 37px)`, `align-items: stretch`. At 1440: three cards of 420.7 px, gap 37.
- From 999 px down: one column, each card `max-width: 560px; margin-inline: auto`, gap 20. At 390: cards 342 px wide.
- Card `article.plan`: background #fff, border 1 px `var(--border)`, radius `var(--r-m)`, padding `clamp(22px, 2.06vw, 30px)` (30 / 22), `display: flex; flex-direction: column`.
- Highlighted card `.plan--pick` (Pro): `border-color: var(--indigo); box-shadow: 0 0 0 1px var(--indigo)` (a 2 px indigo outline; no drop shadow, no size change).

Inside each card, in this order:

| # | Element | Spec |
|---|---|---|
| 1 | Tag row `.plan__tag` | Height 28 px on every card so names align. Pro holds a pill: 13 px / 600, padding 5 px 10 px, radius 999, background `var(--indigo)`, colour #fff. Atelier and Marchés: empty, `aria-hidden="true"`. On phone the empty rows are `display: none`. |
| 2 | Name `h3.plan__name` | Margin-top 10. `font: 600 clamp(26px, 2.2vw, 32px)/1.1 var(--head)`, `font-stretch: var(--wide)`, `letter-spacing: -0.5px`. |
| 3 | For whom `p.plan__who` | Margin-top 8. 16 px / 1.45, `var(--text-2)`. `min-height: 70px` at 1000 px and up (3 lines) so prices align; none below. |
| 4 | Price `p.plan__price` | Margin-top 22. One flex row, `align-items: baseline`, gap 10, `flex-wrap: wrap`. Figure `.plan__num`: `font: 800 clamp(48px, 4.44vw, 64px)/1 var(--head)`, `font-stretch: var(--wide)`, `letter-spacing: -0.75px`. Unit `.plan__unit`: `font: 500 18px/1.2 var(--body)`, colour `var(--ink)`, holds "DH HT / mois" or "DH HT / an". "HT" is never smaller than 18 px and never grey. |
| 5 | Billing line `p.plan__bill` | Margin-top 10. 14 px / 1.5, `var(--text-2)`. Two lines (see 6.3). `min-height: 42px`. |
| 6 | Button | Margin-top 22. `.btn .btn--lg`, `width: 100%`. Pro: `.btn--primary`. Atelier, Marchés: `.btn--dark`. `href="demo.html" data-demo`. |
| 7 | Under button `p.plan__nocard` | Margin-top 10. 13 px, `var(--muted)`, centred. |
| 8 | Capacity `ul.plan__caps` | Margin-top 22, padding-top 20, border-top 1 px `var(--border)`. Two rows, gap 10. Each row: icon 20 px `var(--indigo)` (`#i-face` for accounts, `#i-camera` for documents), then text 16 px with the number in `<b>` 600. Under the documents row a 13 px `var(--muted)` hint. |
| 9 | List label `p.plan__plus` | Margin-top 22. 14 px / 600, `var(--ink)`. |
| 10 | Features `ul.plan__feats` | Margin-top 12. Rows gap 10, 15 px / 1.45, `var(--text-2)`. Each row: `#i-check` 18 px `var(--indigo)`, `margin-top: 2px`, then text. A row can end with `<span class="pill">pilote</span>` (existing `.pill`). |
| 11 | Note `p.plan__note` (Marchés only) | Margin-top 14. 13 px / 1.5, `var(--muted)`. |

Reassurance line under the grid, `ul.tf-sure`: margin-top 30 / 22; `display: flex; flex-wrap: wrap; justify-content: center; gap: 10px 28px`; 15 px, `var(--text-2)`; each item starts with `#i-check` 16 px `var(--indigo)`. On phone: one column, left aligned (`justify-content: flex-start; flex-direction: column`). After it, centred, margin-top 22: `a.link-arrow` "Parler à l'équipe" (`data-demo`).

### C. Comparison table (`.tf-compare`)

- White. `.sec` padding (89 / 48). `.head-row` with `h2.h2` on the left and, on the right, `a.link-arrow` back to `#formules` (hidden on phone with `.hide-s`).
- One `<table class="cmp">`, `width: 100%; border-collapse: collapse; table-layout: fixed`. `<caption class="sr-only">`.
- Columns at 1440: feature column 616 px, three plan columns of 240 px (`<colgroup>`: `<col>` then three `<col style="width:240px">`). From 761 to 1100 px: plan columns 150 px.
- `<thead>`, one row, **sticky**: `position: sticky; top: calc(var(--nav-h) + 15px); z-index: 2` on each `th` (79 px desktop, 67 px phone; the nav is fixed above it). Background #fff, border-bottom 1 px `var(--ink)`. Cell padding 14 px 12 px, text centred. Content: plan name 18 px / 600 `var(--head)`; under it the price 14 px / 400 `var(--text-2)` in `.is-m` / `.is-y` versions (6.4). The first header cell holds sr-only text.
- Five `<tbody>` groups. Each starts with a row holding one `<th colspan="4" scope="rowgroup" class="cmp__group">`: 13 px / 600, uppercase, `letter-spacing: .06em` (none in Arabic: the existing `:lang(ar)` rule already resets it; Arabic size 14 px), `var(--muted)`, text-align start, padding 36px 0 10px, border-bottom 1 px `var(--border)`.
- Feature rows: `<th scope="row">` 16 px / 400, `var(--ink)`, text-align start, padding 16 px 16 px 16 px 0 (logical), optional `<small>` on its own line 13 px `var(--muted)`. Cells `<td>` centred, padding 16 px 12 px. Row border-bottom 1 px `var(--border)`. Min row height 56 px. Row hover: background `var(--surface-2)`.
- Cell content:
  - Included: `<svg class="icon cmp__yes" aria-hidden="true"><use href="#i-check"/></svg><span class="sr-only">Inclus</span>`; icon 20 px, `var(--indigo)`, `stroke-width: 2.4`, `margin-inline: auto`.
  - Not included: `<span aria-hidden="true" class="cmp__no">–</span><span class="sr-only">Non inclus</span>`; the dash 16 px, `var(--muted)`.
  - Pilot: `<span class="pill">pilote</span>` (visible text, no extra sr-only).
  - Numbers: 16 px / 600, `var(--ink)`, in `<bdi dir="ltr">` on the Arabic page.
- Pro column tint: every Pro cell (header and body, `.cmp__pick`) has background `var(--indigo-50)`. Ink on #F3F2FF and indigo on #F3F2FF both pass AA.
- `<tfoot>`: one row, first cell empty, then three `.btn` (not `--lg`) "Essai gratuit 30 jours", Pro primary, others dark, padding 20 px 12 px, no bottom border.
- Under the table, `p.tf-ht` again (14 px, `var(--text-2)`, margin-top 18).

**On phone (≤ 760 px), still one table, no horizontal scroll:**
- Each `tr` becomes a 3-column grid: `display: grid; grid-template-columns: repeat(3, 1fr)`.
- The row label (`th[scope="row"]`) spans all three columns (`grid-column: 1 / -1`): 15 px / 500, padding 14px 0 2px, no border. The three cells sit under it, 40 px high, centred. The row's bottom border stays on the `tr`.
- The group heading spans all three columns; padding 28px 0 8px.
- Header row: the first (empty) header cell gets the `.sr-only` clip; the three plan names show at 14 px / 600, 44 px high, no price line (`.is-m`, `.is-y` hidden inside `thead` on phone). The whole `thead tr` is the sticky element here (`position: sticky; top: 67px`), background #fff, border-bottom 1 px `var(--ink)`.
- Pro tint stays on the middle cell of every row.
- `<tfoot>` is hidden; a single full-width `.btn.btn--primary.btn--lg` "Essai gratuit 30 jours" follows the table (in the HTML as `.cmp__cta`, shown only on phone).
- Because `display: grid` on rows removes table semantics in some browsers, write the roles in the HTML: `role="table"` on `<table>`, `role="rowgroup"` on `thead` / `tbody` / `tfoot`, `role="row"` on `tr`, `role="columnheader"` on header cells, `role="rowheader"` on row labels, `role="cell"` on `td`. Group heading rows: `role="row"` with the `th` as `role="columnheader"` and `aria-colspan="4"`.

### D. The trial in three steps (`.tf-trial`)

- Full-bleed, background `var(--band)`, colour #fff, padding-block `var(--sec)` (89 / 48). Same role as the deep band on the home page.
- `h2.h2` (white) and a `.lead` (white, max-width 640) at the start, left aligned (text-align start).
- `ol.steps`: margin-top `clamp(36px, 4.4vw, 64px)`; three columns, gap `clamp(24px, 2.56vw, 37px)` (420.7 px each at 1440); `list-style: none; padding: 0`. Phone: one column, gap 0.
- Each `li`: border-top 1 px `rgba(255,255,255,.3)`, padding-top 22. Content:
  1. `.tag` (existing class from the Said band; the first step uses the active look: background `var(--indigo-300)`, colour `var(--ink)`);
  2. big line `.steps__big`: `font: 800 clamp(40px, 4.44vw, 64px)/1 var(--head)`, `font-stretch: var(--wide)`, `letter-spacing: -0.75px`, margin-top 16;
  3. text 16 px / 1.5, colour #fff, margin-top 12, max-width 360 px.
  Phone: each `li` has padding-block 22.
- After the list: margin-top `clamp(36px, 4.4vw, 64px)`, `.btn.btn--light.btn--lg` "Essai gratuit 30 jours".

### E. Extras and terms (`.tf-extras`)

- White, `.sec`. `h2.h2` left aligned, then `.lead` (max-width 640, margin-top 22).
- Grid `.extras`: margin-top `clamp(32px, 3.6vw, 52px)`; four columns, gap `clamp(24px, 2.56vw, 37px)` (306 px each at 1440). 761–1100 px: two columns. Phone: one column, gap 12.
- Card `.extra`: border 1 px `var(--border)`, radius `var(--r-m)`, padding 22, background #fff, `display: flex; flex-direction: column; gap: 10px`, min-height 220 px (none on phone). Content:
  1. icon 26 px `var(--indigo)`;
  2. `h3`: `font: 400 var(--h3)/1.25 var(--head)`;
  3. price line `.extra__price`: `font: 600 clamp(24px, 2.08vw, 30px)/1.1 var(--head)`, with the unit ("DH HT") at 16 px / 500 on the same baseline;
  4. `p`: 15 px / 1.5, `var(--text-2)`, `margin-top: auto`.
- Under the grid `p.tf-ht` (14 px, `var(--text-2)`, margin-top 18).

### F. FAQ (`.tf-faq`)

- White, `.sec`, with a 1 px `var(--border)` top line on the inner `.wrap` (padding-top `var(--sec)`, the section's own top padding set to 0).
- Two columns at 1000 px and up: `grid-template-columns: 5fr 7fr`, gap `clamp(24px, 2.56vw, 37px)`. Left: `h2.h2`, then a 16 px `var(--text-2)` paragraph with a `.link-arrow` (`data-demo`), `position: sticky; top: 110px; align-self: start`. Right: the list. Below 1000 px: one column, heading first, list margin-top 28.
- List: eight native `<details class="q">`, no JavaScript. Border-top 1 px `var(--border)` on each, and a border-bottom on the last.
- `<summary>`: `display: flex; justify-content: space-between; align-items: center; gap: 16px`; padding 20px 0; min-height 64 px; `font: 400 var(--h3)/1.25 var(--head)` (22 / 20); cursor pointer; `list-style: none` and `::-webkit-details-marker { display: none }`. At the end, `#i-chev` 20 px that rotates 180° when `details[open]` (`transition: transform .2s var(--ease)`). Hover: colour `var(--indigo)`.
- Answer `p`: 16 px / 1.6, `var(--text-2)`, max-width 640 px, padding 0 0 22px.
- The first question is `open` in the HTML.

### G. Closing band

- Reuse `section.end > .wrap > .final` unchanged (indigo card, radius `--r-m`, title at `--h1` uppercase). Add a button row `.final__cta`: `display: flex; flex-wrap: wrap; gap: 10px`; `.btn.btn--dark.btn--lg` then `.btn.btn--light.btn--lg`. Phone: both buttons full width, stacked.
- The sticky behaviour of `.end` under the footer stays as on the home page.

## 5. Arabic page: layout notes

- `<html lang="ar" dir="rtl">`. `tarifs.css` uses logical properties only, so the layout mirrors without extra rules. Check: table text-align start, the FAQ chevron at the inline end, the Pro pill.
- No uppercase and no letter-spacing in Arabic (already forced by `:lang(ar)` in `styles.css`). Add to `tarifs.css`:
  - `html:lang(ar) .tf-h1 { font-weight: 700; line-height: 1.25; font-size: clamp(36px, 4.4vw, 60px); }`
  - `html:lang(ar) .plan__name, html:lang(ar) .steps__big, html:lang(ar) .extra__price { line-height: 1.3; }`
  - `html:lang(ar) summary, html:lang(ar) .extra h3 { font-weight: 600; line-height: 1.5; }`
  - `html:lang(ar) .cmp__group { font-size: 14px; }`
  - `html:lang(ar) .plan__who { min-height: 92px; }` at 1000 px and up.
- **Numbers:** every figure (prices, 30, 5 / 12 / 25, 100 / 300 / 600, 10, 12) sits in `<bdi dir="ltr">`, Western digits, e.g. `<bdi dir="ltr">2&#8239;990</bdi> درهم`. The price figure keeps Archivo 800 expanded (`.plan__num:lang(fr)` pattern: put `lang="fr"` on the `<bdi>` so the Latin font and weight apply, as `styles.css` does for `.fact b:lang(fr)`).
- **Latin words** (Atelier, Pro, Marchés, Claude, ChatGPT, Excel, CSV, Odoo, Drive, PIN, CRM, Mosaid): wrap in `<span lang="fr" dir="ltr">`.
- **Price unit order in Arabic:** figure, then "درهم", then the small line "دون احتساب الرسوم / في الشهر". The unit `.plan__unit` is 17 px / 600 in Arabic and wraps under the figure if needed.
- `demo.html` and `legal.html` are French only: links to them keep `hreflang="fr"` as on `ar.html`.

## 6. Copy, section by section (French | Arabic)

In the Arabic column, `⟦x⟧` means "wrap x in `<bdi dir="ltr">`" (numbers) or `<span lang="fr" dir="ltr">` (Latin words).

### 6.1 Hero

| Slot | Français | العربية |
|---|---|---|
| Badge | Essai gratuit de 30 jours, sans carte bancaire | تجربة مجانية لمدة ⟦30⟧ يوماً، دون بطاقة بنكية |
| H1 | Des prix clairs, en dirhams. | أسعار واضحة، بالدرهم. |
| Lead | Trois formules, selon votre métier. Vous essayez 30 jours gratuitement, puis vous choisissez. | ثلاث صيغ حسب نشاط مقاولتك. جرّب ⟦30⟧ يوماً مجاناً، ثم اختر ما يناسبك. |
| Toggle legend (sr-only) | Période de facturation | فترة الفوترة |
| Toggle option 1 | Trimestriel | كل ثلاثة أشهر |
| Toggle option 2 | Annuel | سنوي |
| Toggle tag | 2 mois offerts | شهران مجاناً |
| HT line (`p.tf-ht`, reused in C and E) | Tous les prix sont en dirhams, hors taxes (HT). La TVA est ajoutée sur la facture. | جميع الأسعار بالدرهم، دون احتساب الرسوم. تُضاف الضريبة على القيمة المضافة في الفاتورة. |

### 6.2 Plan cards: shared strings

| Slot | Français | العربية |
|---|---|---|
| Section h2 (sr-only) | Les trois formules | الصيغ الثلاث |
| Pro tag | Recommandé | الصيغة الموصى بها |
| Unit, monthly | DH HT / mois | درهم · دون احتساب الرسوم / في الشهر |
| Unit, yearly | DH HT / an | درهم · دون احتساب الرسوم / في السنة |
| Button (every card, table, bands) | Essai gratuit 30 jours | جرّب مجاناً لمدة ⟦30⟧ يوماً |
| Under button | Sans carte bancaire | دون بطاقة بنكية |
| Accounts row | **{n}** comptes utilisateurs | **⟦{n}⟧** حساب مستخدم (for 5: **⟦5⟧** حسابات مستخدمين) |
| Documents row | **{n}** documents lus par l'IA par mois | **⟦{n}⟧** وثيقة يقرؤها الذكاء الاصطناعي في الشهر |
| Documents hint | Factures fournisseurs et bons de livraison, lus à partir d'une photo ou d'un fichier. | فواتير المورّدين ووصولات التسليم، تُقرأ من صورة أو ملف. |
| Reassurance 1 | 30 jours d'essai, sans carte bancaire | ⟦30⟧ يوماً من التجربة، دون بطاقة بنكية |
| Reassurance 2 | Prix HT, TVA ajoutée sur la facture | الأسعار دون احتساب الرسوم، والضريبة تُضاف في الفاتورة |
| Reassurance 3 | Paiement d'avance par virement bancaire | الأداء مسبقاً بتحويل بنكي |
| Reassurance 4 | Mise en service offerte avec l'abonnement annuel | مصاريف الانطلاق مجانية مع الاشتراك السنوي |
| Link under the line | Parler à l'équipe | تحدّث إلى فريقنا |

### 6.3 Plan cards: per plan

Billing line, two lines per state (`<br>` between them). Amounts: quarter = 3 months; saving = 2 months.

| | Atelier | Pro | Marchés |
|---|---|---|---|
| Monthly figure | 299 | 799 | 1&#8239;499 |
| Yearly figure | 2&#8239;990 | 7&#8239;990 | 14&#8239;990 |
| Quarter amount | 897 | 2&#8239;397 | 4&#8239;497 |
| Saving | 598 | 1&#8239;598 | 2&#8239;998 |
| Accounts | 5 | 12 | 25 |
| AI documents | 100 | 300 | 600 |

| Slot | Français | العربية |
|---|---|---|
| Billing line, monthly (`.is-m`) | Facturé par trimestre : {quarter} DH HT.<br>Ou {yearly} DH HT par an, 2 mois offerts. | يُفوتَر كل ثلاثة أشهر: ⟦{quarter}⟧ درهم دون احتساب الرسوم.<br>أو ⟦{yearly}⟧ درهم دون احتساب الرسوم في السنة، مع شهرين مجاناً. |
| Billing line, yearly (`.is-y`) | 12 mois pour le prix de 10.<br>Vous économisez {saving} DH HT par an. | ⟦12⟧ شهراً بثمن ⟦10⟧ أشهر.<br>توفّر ⟦{saving}⟧ درهم دون احتساب الرسوم في السنة. |

**Atelier**

| Slot | Français | العربية |
|---|---|---|
| For whom | Pour le commerce, le petit atelier, le négociant. | للمحل التجاري والورشة الصغيرة والتاجر. |
| List label | Dans cette formule : | تشمل هذه الصيغة: |
| Feature 1 | Ventes : devis, commandes, factures, avoirs, encaissements | المبيعات: عروض الأثمان، الطلبيات، الفواتير، الفواتير الدائنة، التحصيل |
| Feature 2 | Suivi des impayés et relevés clients | تتبّع المبالغ غير المؤداة وكشوف حسابات الزبناء |
| Feature 3 | Achats : commandes, réceptions, factures fournisseurs | المشتريات: أوامر الشراء، الاستلام، فواتير المورّدين |
| Feature 4 | Stock : articles, dépôts, mouvements, inventaires, transferts | المخزون: المواد، المستودعات، الحركات، الجرد، التحويلات |
| Feature 5 | Code PIN sur chaque opération d'argent, rôles et droits | رمز سري ⟦PIN⟧ لكل عملية مالية، مع الأدوار والصلاحيات |
| Feature 6 | Import Excel ou CSV, documents, boîte de réception | الاستيراد من ⟦Excel⟧ أو ⟦CSV⟧، الوثائق، صندوق الوارد |

**Pro** (highlighted)

| Slot | Français | العربية |
|---|---|---|
| For whom | Pour le fabricant, l'entreprise de BTP d'une dizaine de personnes, le grossiste avec des commerciaux. | للمصنّع، ولمقاولة البناء التي تضم نحو عشرة أشخاص، ولتاجر الجملة الذي يشغّل مندوبي مبيعات. |
| List label | Tout Atelier, plus : | كل ما في ⟦Atelier⟧، إضافةً إلى: |
| Feature 1 | Fabrication et écran d'atelier | التصنيع وشاشة الورشة |
| Feature 2 | Chantiers, stock de chantier, pointage | الأوراش، مخزون الورش، تسجيل الحضور |
| Feature 3 | Négoce : listes de prix, plafonds de remise et de crédit, commerciaux, retours | تجارة الجملة: لوائح الأسعار، سقوف التخفيض والائتمان، مندوبو المبيعات، المرتجعات |
| Feature 4 | Portefeuille de chèques et de LCN | محفظة الشيكات والكمبيالات |
| Feature 5 | CRM : suivi des opportunités | تتبّع فرص البيع ⟦CRM⟧ |
| Feature 6 | Projets et feuilles de temps | المشاريع وجداول ساعات العمل |

**Marchés**

| Slot | Français | العربية |
|---|---|---|
| For whom | Pour l'entreprise qui soumissionne aux marchés publics. | للمقاولة التي تشارك في الصفقات العمومية. |
| List label | Tout Pro, plus : | كل ما في ⟦Pro⟧، إضافةً إلى: |
| Feature 1 | Dossier d'appel d'offres, lots, coffre des pièces | ملف طلب العروض، الحصص، خزانة الوثائق |
| Feature 2 | Cautions et bordereau des prix | الكفالات وجدول الأثمان |
| Feature 3 | Marchés, attachements, décomptes | الصفقات، كشوف الأشغال، الكشوف الحسابية |
| Feature 4 | Dossier du marché et marge | ملف الصفقة وهامش الربح |
| Feature 5 | Recommandations d'appels d'offres et avis de l'IA sur un dossier `pilote` | اقتراح طلبات العروض ورأي الذكاء الاصطناعي في الملف `تجريبي` |
| Note | Les avis d'appels d'offres sont ajoutés à la main ou à partir d'un lien. | تُضاف إعلانات طلبات العروض يدوياً أو انطلاقاً من رابط. |

### 6.4 Comparison table

| Slot | Français | العربية |
|---|---|---|
| H2 | Tout comparer, ligne par ligne. | قارن بين الصيغ، بنداً بنداً. |
| Link (desktop) | Revenir aux formules | العودة إلى الصيغ |
| Caption (sr-only) | Comparaison des formules Atelier, Pro et Marchés | مقارنة بين صيغ ⟦Atelier⟧ و⟦Pro⟧ و⟦Marchés⟧ |
| First header cell (sr-only) | Fonctionnalité | الخاصية |
| Header price, monthly | {monthly} DH HT / mois | ⟦{monthly}⟧ درهم دون احتساب الرسوم / في الشهر |
| Header price, yearly | {yearly} DH HT / an | ⟦{yearly}⟧ درهم دون احتساب الرسوم / في السنة |
| Included (sr-only) | Inclus | مشمول |
| Not included (sr-only) | Non inclus | غير مشمول |
| Pilot pill | pilote | تجريبي |
| Phone button under the table | Essai gratuit 30 jours | جرّب مجاناً لمدة ⟦30⟧ يوماً |

Rows. Cells are Atelier / Pro / Marchés; ✓ = included, – = not included. A second line in a row is the `<small>`.

| # | Français | العربية | A | P | M |
|---|---|---|---|---|---|
| **G1** | **Utilisateurs et documents** | **المستخدمون والوثائق** | | | |
| 1 | Comptes utilisateurs | حسابات المستخدمين | 5 | 12 | 25 |
| 2 | Documents lus par l'IA, par mois<br><small>Factures fournisseurs et bons de livraison, lus à partir d'une photo ou d'un fichier. Lecture activée entreprise par entreprise.</small> | الوثائق التي يقرؤها الذكاء الاصطناعي في الشهر<br><small>فواتير المورّدين ووصولات التسليم، تُقرأ من صورة أو ملف. تُفعَّل القراءة لكل مقاولة على حدة.</small> | 100 | 300 | 600 |
| **G2** | **Gestion de tous les jours** | **التسيير اليومي** | | | |
| 3 | Ventes : devis, commandes, factures, avoirs, encaissements, suivi des impayés et relevés clients | المبيعات: عروض الأثمان، الطلبيات، الفواتير، الفواتير الدائنة، التحصيل، تتبّع المبالغ غير المؤداة وكشوف حسابات الزبناء | ✓ | ✓ | ✓ |
| 4 | Achats : commandes, réceptions, factures fournisseurs | المشتريات: أوامر الشراء، الاستلام، فواتير المورّدين | ✓ | ✓ | ✓ |
| 5 | Stock : articles, dépôts, mouvements, inventaires, transferts | المخزون: المواد، المستودعات، الحركات، الجرد، التحويلات | ✓ | ✓ | ✓ |
| 6 | Contacts, documents (Drive), boîte de réception, import Excel ou CSV | جهات الاتصال، الوثائق ⟦Drive⟧، صندوق الوارد، الاستيراد من ⟦Excel⟧ أو ⟦CSV⟧ | ✓ | ✓ | ✓ |
| 7 | Code PIN sur chaque opération d'argent, rôles et droits, connexion par le visage sur les appareils partagés | رمز سري ⟦PIN⟧ لكل عملية مالية، الأدوار والصلاحيات، الدخول بالتعرّف على الوجه في الأجهزة المشتركة | ✓ | ✓ | ✓ |
| **G3** | **Métiers** | **المهن** | | | |
| 8 | Fabrication et écran d'atelier | التصنيع وشاشة الورشة | – | ✓ | ✓ |
| 9 | Chantiers, stock de chantier, pointage | الأوراش، مخزون الورش، تسجيل الحضور | – | ✓ | ✓ |
| 10 | Négoce : listes de prix, plafonds de remise, plafonds et blocages de crédit, commerciaux, portefeuille de chèques et de LCN, retours | تجارة الجملة: لوائح الأسعار، سقوف التخفيض، سقوف الائتمان وتوقيفه، مندوبو المبيعات، محفظة الشيكات والكمبيالات، المرتجعات | – | ✓ | ✓ |
| 11 | CRM : suivi des opportunités | تتبّع فرص البيع ⟦CRM⟧ | – | ✓ | ✓ |
| 12 | Projets et feuilles de temps | المشاريع وجداول ساعات العمل | – | ✓ | ✓ |
| **G4** | **Marchés publics** | **الصفقات العمومية** | | | |
| 13 | Dossier d'appel d'offres, lots, coffre des pièces, cautions, bordereau des prix | ملف طلب العروض، الحصص، خزانة الوثائق، الكفالات، جدول الأثمان | – | – | ✓ |
| 14 | Marchés, attachements, décomptes, dossier du marché et marge | الصفقات، كشوف الأشغال، الكشوف الحسابية، ملف الصفقة وهامش الربح | – | – | ✓ |
| 15 | Recommandations d'appels d'offres et avis de l'IA sur un dossier<br><small>Avis ajoutés à la main ou à partir d'un lien.</small> | اقتراح طلبات العروض ورأي الذكاء الاصطناعي في الملف<br><small>تُضاف الإعلانات يدوياً أو انطلاقاً من رابط.</small> | – | – | pilote / تجريبي |
| **G5** | **IA et accès** | **الذكاء الاصطناعي والولوج** | | | |
| 16 | Connecteur IA : Claude ou ChatGPT lit vos chiffres et prépare des devis brouillons<br><small>Activé entreprise par entreprise.</small> | الربط مع الذكاء الاصطناعي: يقرأ ⟦Claude⟧ أو ⟦ChatGPT⟧ أرقامك ويُعدّ مسودات عروض الأثمان<br><small>يُفعَّل لكل مقاولة على حدة.</small> | ✓ | ✓ | ✓ |
| 17 | Application en français (écrans en arabe à venir), sur ordinateur ou dans le navigateur du téléphone | التطبيق باللغة الفرنسية (الواجهة العربية قادمة)، على الحاسوب أو في متصفّح الهاتف | ✓ | ✓ | ✓ |

The "AI budget cap" row of the grid is **not** shown.

### 6.5 The trial in three steps

| Slot | Français | العربية |
|---|---|---|
| H2 | L'essai, étape par étape. | التجربة، مرحلةً بمرحلة. |
| Lead | Vous savez d'avance ce qui se passe, y compris si vous ne vous abonnez pas. | تعرف مسبقاً ما سيحدث، حتى إن لم تشترك. |
| Step 1 tag | Jours 1 à 30 | من اليوم ⟦1⟧ إلى ⟦30⟧ |
| Step 1 big | Accès complet | ولوج كامل |
| Step 1 text | Toute la formule choisie, gratuitement et sans carte bancaire. | الصيغة التي اخترتها كاملةً، مجاناً ودون بطاقة بنكية. |
| Step 2 tag | Les 30 jours suivants | الأيام ⟦30⟧ الموالية |
| Step 2 big | Lecture seule | قراءة فقط |
| Step 2 text | Sans abonnement, vous consultez toujours vos données, mais vous ne pouvez plus en saisir. | دون اشتراك، تواصل الاطلاع على معطياتك، لكن لا يمكنك إدخال معطيات جديدة. |
| Step 3 tag | Ensuite | بعد ذلك |
| Step 3 big | Compte verrouillé | حساب مقفل |
| Step 3 text | L'accès est fermé. Vos données sont conservées. | يُغلق الولوج. وتبقى معطياتك محفوظة. |
| Button | Essai gratuit 30 jours | جرّب مجاناً لمدة ⟦30⟧ يوماً |

### 6.6 Extras and terms

| Slot | Français | العربية |
|---|---|---|
| H2 | Options et conditions. | الخيارات والشروط. |
| Lead | Rien d'autre à payer que ce qui est écrit ici. | لا تؤدي شيئاً غير ما هو مكتوب هنا. |
| Card 1 icon | `#i-camera` | |
| Card 1 title | 100 documents IA en plus | ⟦100⟧ وثيقة إضافية للذكاء الاصطناعي |
| Card 1 price | 99 DH HT | ⟦99⟧ درهم · دون احتساب الرسوم |
| Card 1 text | Quand le quota du mois ne suffit pas. Sur demande : notre équipe les ajoute à votre compte. | عندما لا تكفي حصة الشهر. عند الطلب: يضيفها فريقنا إلى حسابك. |
| Card 2 icon | `#i-table` | |
| Card 2 title | Mise en service | مصاريف الانطلاق |
| Card 2 price | 990 à 3&#8239;990 DH HT <small>une seule fois</small> | من ⟦990⟧ إلى ⟦3 990⟧ درهم · دون احتساب الرسوم <small>مرة واحدة</small> |
| Card 2 text | Atelier 990, Pro 1 990, Marchés 3 990 DH HT, sur la première facture, jamais pendant l'essai. Offerte avec l'abonnement annuel. Elle comprend l'ouverture de votre société, l'import de vos données (clients, fournisseurs, articles, stock de départ, factures ouvertes) et une séance de formation. | (see ar-tarifs.html) |
| Card 3 icon | `#i-chat` | |
| Card 3 title | Abonnement annuel | الاشتراك السنوي |
| Card 3 price | 2 mois offerts | شهران مجاناً |
| Card 3 text | 10 mois payés pour 12, et la mise en service offerte. | تؤدي ⟦10⟧ أشهر وتستفيد من ⟦12⟧، ومصاريف الانطلاق مجانية. |
| Card 4 icon | `#i-cash` | |
| Card 4 title | Comment payer | كيف تؤدي |
| Card 4 price | Par trimestre ou par an, d'avance | كل ثلاثة أشهر أو كل سنة، مسبقاً |
| Card 4 text | Par virement bancaire uniquement, sur facture de RISMA Technologies. Pas de chèque, pas de carte. | بتحويل بنكي فقط، بفاتورة من ⟦RISMA Technologies⟧. لا نقبل الشيك ولا البطاقة البنكية. |

The `<small>` in card 3's price is 14 px / 400, `var(--text-2)`. Card 4's "price" is text, so it uses 22 px there (`.extra__price--text { font-size: var(--h3); }`).

### 6.7 FAQ

| Slot | Français | العربية |
|---|---|---|
| H2 | Questions fréquentes. | أسئلة متكرّرة. |
| Side text | Une autre question ? | هل لديك سؤال آخر؟ |
| Side link | Parler à l'équipe | تحدّث إلى فريقنا |

| # | Français | العربية |
|---|---|---|
| Q1 | Les prix affichés sont-ils hors taxes ? | هل الأسعار المعروضة دون احتساب الرسوم؟ |
| A1 | Oui. Tous les prix de cette page sont en dirhams, hors taxes (HT). La TVA est ajoutée sur votre facture. | نعم. جميع الأسعار في هذه الصفحة بالدرهم ودون احتساب الرسوم. تُضاف الضريبة على القيمة المضافة في فاتورتك. |
| Q2 | Comment se passe l'essai gratuit ? | كيف تتم التجربة المجانية؟ |
| A2 | Vous avez 30 jours d'accès complet, sans carte bancaire. Si vous ne vous abonnez pas, le compte passe en lecture seule pendant 30 jours : vous consultez vos données sans pouvoir en saisir. Ensuite il est verrouillé. Vos données sont conservées. | تستفيد من ⟦30⟧ يوماً من الولوج الكامل، دون بطاقة بنكية. إن لم تشترك، يصبح الحساب للقراءة فقط لمدة ⟦30⟧ يوماً: تطّلع على معطياتك دون إدخال معطيات جديدة. بعد ذلك يُقفل الحساب، وتبقى معطياتك محفوظة. |
| Q3 | Comment se fait le paiement ? | كيف يتم الأداء؟ |
| A3 | Par virement bancaire uniquement, d'avance, par trimestre ou par an, sur facture de RISMA Technologies. Le chèque n'est pas accepté. Avec l'abonnement annuel, vous payez 10 mois pour 12 et la mise en service est offerte. | بتحويل بنكي فقط، مسبقاً، كل ثلاثة أشهر أو كل سنة، بفاتورة من ⟦RISMA Technologies⟧. لا نقبل الشيك. مع الاشتراك السنوي، تؤدي ⟦10⟧ أشهر وتستفيد من ⟦12⟧، ومصاريف الانطلاق مجانية. |
| Q4 | Qu'est-ce qu'un « document lu par l'IA » ? | ما المقصود بـ«وثيقة يقرؤها الذكاء الاصطناعي»؟ |
| A4 | C'est une facture fournisseur ou un bon de livraison que Mosaid lit à partir d'une photo ou d'un fichier, pour préparer un brouillon. La lecture peut se tromper, surtout sur une photo : vous vérifiez et vous validez chaque brouillon. Elle est activée entreprise par entreprise. | هي فاتورة مورّد أو وصل تسليم يقرؤه ⟦Mosaid⟧ من صورة أو ملف ليُعدّ مسودة. قد تخطئ القراءة، خصوصاً من صورة: لذلك تراجع كل مسودة وتصادق عليها بنفسك. وتُفعَّل القراءة لكل مقاولة على حدة. |
| Q5 | Et si j'ai plus de documents que mon quota ? | وماذا لو تجاوزتُ حصتي من الوثائق؟ |
| A5 | Vous ajoutez 100 documents pour 99 DH HT. Écrivez-nous : notre équipe les ajoute à votre compte. L'ajout n'est pas automatique. | تضيف ⟦100⟧ وثيقة مقابل ⟦99⟧ درهماً دون احتساب الرسوم. راسلنا، وسيضيفها فريقنا إلى حسابك. الإضافة ليست تلقائية. |
| Q6 | Que comprend la mise en service ? | ماذا تشمل مصاريف الانطلاق؟ |
| A6 | L'ouverture de votre société dans Mosaid, l'import de vos données par notre équipe (clients, fournisseurs, articles, stock de départ, factures ouvertes) et une séance de formation. Elle est facturée une seule fois, sur la première facture après l'essai : 990 DH HT (Atelier), 1 990 DH HT (Pro) ou 3 990 DH HT (Marchés). Elle est offerte avec l'abonnement annuel. | (see ar-tarifs.html) |
| Q7 | L'application est-elle en arabe ? Faut-il l'installer sur le téléphone ? | هل التطبيق متوفر بالعربية؟ وهل يجب تثبيته على الهاتف؟ |
| A7 | L'application est en français pour l'instant ; les écrans en arabe arrivent. Il n'y a rien à installer : Mosaid s'utilise sur ordinateur et dans le navigateur de votre téléphone. | التطبيق متوفر حالياً باللغة الفرنسية، والواجهة العربية قادمة. ولا حاجة إلى تثبيت أي شيء: يُستعمل ⟦Mosaid⟧ على الحاسوب وفي متصفّح هاتفك. |
| Q8 | Que veut dire « pilote » dans la formule Marchés ? | ماذا تعني كلمة «تجريبي» في صيغة ⟦Marchés⟧؟ |
| A8 | Les recommandations d'appels d'offres et l'avis de l'IA sur un dossier sont encore en test avec nos premiers clients. Les avis d'appels d'offres sont ajoutés à la main ou à partir d'un lien. | اقتراح طلبات العروض ورأي الذكاء الاصطناعي في الملف ما زالا قيد الاختبار مع زبنائنا الأوائل. وتُضاف إعلانات طلبات العروض يدوياً أو انطلاقاً من رابط. |

### 6.8 Closing band

| Slot | Français | العربية |
|---|---|---|
| H2 | Essayez 30 jours. | جرّب ⟦30⟧ يوماً. |
| Line | Sans carte bancaire. Vos données sont conservées. | دون بطاقة بنكية. ومعطياتك تبقى محفوظة. |
| Button 1 (`.btn--dark`) | Essai gratuit 30 jours | جرّب مجاناً لمدة ⟦30⟧ يوماً |
| Button 2 (`.btn--light`) | Parler à l'équipe | تحدّث إلى فريقنا |

### 6.9 Navigation and footer strings

| Slot | Français | العربية |
|---|---|---|
| Nav item | Tarifs | الأسعار |
| Footer link | Tarifs | الأسعار |
| Skip link, announcement bar, nav CTA, login | as on `index.html` | as on `ar.html` |

### 6.10 Dialog (tarifs pages only)

Copy the `<dialog class="demo">` of the matching home page. Change only the intro `<p>` under the title. Check that `form.js` does not overwrite that paragraph.

| Slot | Français | العربية |
|---|---|---|
| Intro | Laissez vos coordonnées : notre équipe vous recontacte pour ouvrir votre essai gratuit de 30 jours. | اترك معلوماتك، وسيتصل بك فريقنا لفتح تجربتك المجانية لمدة ⟦30⟧ يوماً. |

Do not add fields to the form (the API contract is not part of this job).

## 7. Arabic wording notes for the reviewer

- HT is "دون احتساب الرسوم" everywhere, never an abbreviation. VAT is written in full: "الضريبة على القيمة المضافة".
- Terms follow `ar.html`: المقاولة، الزبناء، الأوراش، الصفقات العمومية، عروض الأثمان، الكفالات، جدول الأثمان، كشوف الأشغال، الكشوف الحسابية، الكمبيالات (LCN), صندوق الوارد.
- "pilote" is "تجريبي". "Recommandé" is "الصيغة الموصى بها".
- The reader is addressed in the singular masculine ("جرّب", "اختر"), as on `ar.html`'s buttons.
- A native Arabic reader must check the page before it ships (as was done for `ar.html`).

## 8. Navigation and footer changes

**"Tarifs" goes third in the desktop menu** (after Solutions, before Said), because `styles.css` hides the 4th item and later at 1100 px and below. Check at 1101–1250 px that the six items and "Se connecter" still fit on one line; if they do not, stop and report it (the breakpoint lives in `styles.css`, which this job does not change).

`index.html` (same three places in `ar.html`, with "الأسعار" and `href="ar-tarifs.html"`):
1. Desktop menu: after the Solutions `</li>` (line 97), add `<li class="nav__item"><a href="tarifs.html">Tarifs</a></li>`.
2. Phone menu `.mpanel`: after the Solutions `</details>` (line 117), add `<a href="tarifs.html">Tarifs</a>`.
3. Footer, column "Accès" (line 416): add `<li><a href="tarifs.html">Tarifs</a></li>` after "Demander une démo".

On `tarifs.html` and `ar-tarifs.html`:
- Same nav, phone panel and footer markup as the home page of that language, with the Tarifs link carrying `aria-current="page"` (style: `.nav__item > a[aria-current="page"] { background: var(--paper); }`).
- Every in-page anchor of the home page gets the home URL in front: `./#fonctions`, `./#assistant`… (FR) and `ar.html#fonctions`… (AR). Remove the `data-slide` attributes (that slider is not on this page).
- Footer "Langue" column: Français → `tarifs.html`, العربية → `ar-tarifs.html`, `aria-current="page"` on the current one. The phone panel's language link on the Arabic page points to `tarifs.html`.
- Announcement bar: unchanged.
- **Remove on these two pages only** (rule 4): the mega-menu entries "Comptabilité" and "Voix en darija"; the words "et messages WhatsApp" in the "Boîte de réception" sub-line (it becomes "Photos et PDF" / "صور وملفات PDF"); "Comptabilité" in the phone panel; "Comptabilité" and "Voix en darija" in the footer. Same entries in Arabic.

## 9. SEO and head

| Tag | `tarifs.html` | `ar-tarifs.html` |
|---|---|---|
| `<title>` | Tarifs Mosaid — ERP pour PME marocaines, dès 299 DH HT | أسعار Mosaid: نظام تسيير للمقاولات المغربية ابتداءً من 299 درهماً |
| `meta description` | Trois formules : Atelier 299, Pro 799, Marchés 1&#8239;499 DH HT par mois. Essai gratuit de 30 jours sans carte bancaire. Deux mois offerts sur l'abonnement annuel. | ثلاث صيغ: Atelier بـ299، Pro بـ799، Marchés بـ1&#8239;499 درهماً في الشهر دون احتساب الرسوم. تجربة مجانية لمدة 30 يوماً دون بطاقة بنكية، وشهران مجاناً مع الاشتراك السنوي. |
| `canonical` | `https://mosaid.ma/tarifs.html` | `https://mosaid.ma/ar-tarifs.html` |
| `hreflang` | fr → `tarifs.html`, ar → `ar-tarifs.html` (both tags on both pages) | same |
| `og:title` | same as title | same as title |
| `og:description` | Atelier 299, Pro 799, Marchés 1&#8239;499 DH HT par mois. Essai gratuit de 30 jours. | ثلاث صيغ ابتداءً من 299 درهماً في الشهر دون احتساب الرسوم. تجربة مجانية 30 يوماً. |
| `og:locale` | `fr_MA` | `ar_MA` |
| `theme-color` | as home | as home |

- One `<h1>`; sections use `<h2>`; plan names, extras and FAQ questions (inside `<summary>`, as `<h3>`) use `<h3>`.
- No JSON-LD price markup for now (prices are being tested with pilots).
- Add `tarifs.html` and `ar-tarifs.html` to the home pages' internal links (done by section 8).

## 10. Accessibility

- **Contrast (AA):** ink #0E0E14, `--text-2` #3E4052 and `--muted` #5A5C70 on white and on `--ground`; white on `--indigo` (7.4:1) and on `--band`; `--indigo-press` on `--indigo-100` (pills, toggle tag); indigo check icons on white and on `--indigo-50` (above 3:1 for graphics). Do not use `--muted` below 13 px, and do not put `--muted` text on `--indigo-50`: on the Pro column the dash and the header price use `--text-2`. Run `tools/contrast.mjs` on both pages, desktop and phone: 0 failures.
- **Focus:** the global `:focus-visible` ring applies to links, buttons and `summary`. The toggle shows the ring on the visible span. On the indigo closing card and the deep band, focused buttons get `outline-color: #fff` (the indigo ring is invisible there).
- **Keyboard:** toggle = Tab then arrows; FAQ = Enter / Space on `summary`; dialog as on the home page. Nothing depends on hover.
- **Table:** real `<table>` with `<caption>`, `scope="col"` on plan headers, `scope="row"` on labels, `scope="rowgroup"` on group headings, plus the explicit roles of section 4.C so the phone layout keeps its semantics. Symbols always have a text alternative ("Inclus" / "Non inclus"). Test with a screen reader in the phone layout: each cell must announce its plan and its row.
- **Prices:** only the active version is in the accessibility tree. "HT" is visible text, never a tooltip. Write `<abbr title="hors taxes">HT</abbr>` once, in the HT line of the hero; plain "HT" elsewhere.
- **Motion:** only colour and chevron transitions (0.2 s); the global reduced-motion rule already covers them.
- **Targets:** buttons 48 px, toggle options 44 px, `summary` 64 px.
- **Zoom / reflow:** at 320 px width nothing scrolls sideways; the toggle wraps its tag under "Annuel" if needed (`flex-wrap` on the span).
- **Language:** `lang="fr"` on Latin words inside the Arabic page; `lang="ar"` on the "العربية" link of the French page.

## 11. Performance

- Static HTML. New weight: `tarifs.css` (target under 6 KB before gzip) and about 30 KB of HTML per page. No image beyond the logo and the SVG sprite; no new font file; Arabic font files load only on the Arabic page (`unicode-range`).
- `main.js` runs unchanged: it already returns early when there is no hero, tabs or sliders. Check the console is clean on both pages.
- No layout shift: the tag row, "for whom" and billing lines have fixed minimum heights, and the toggle swaps text of the same line count.
- Targets, as for the home page: Lighthouse phone 95+ performance, 100 accessibility / best practices / SEO, CLS 0 (≤ 0.005 on the Arabic page).

## 12. Acceptance checks for the builder

1. At 1440 px: three cards of about 421 px with 37 px gaps, Pro outlined in indigo with its tag; names, prices and buttons aligned across the three cards.
2. At 390 px: cards stacked at 342 px; the table shows a label line then three centred cells, with the plan names stuck under the nav; no sideways scroll at 390 or at 320.
3. Toggle: mouse, keyboard and screen reader; every price on the page (cards and table header) changes together. With JavaScript off it still works. With `:has()` unsupported (test by temporarily renaming the selector) the toggle is hidden and monthly plus the yearly line show.
4. Search both HTML files for these words and find none: WhatsApp, واتساب, darija, الدارجة, voix, Comptabilité, المحاسبة, grand livre, carte bancaire en ligne, iPhone, Android, App Store, marge, USD, "20 %", "en arabe" other than in "écrans en arabe à venir" and Q7, relance. ("sans carte bancaire" for the trial is allowed.)
5. Every amount on both pages is followed by HT / دون احتساب الرسوم. Amounts match the grid: 299 / 799 / 1&#8239;499; 2 990 / 7 990 / 14 990; 99; setup 990 / 1 990 / 3 990; quarterly 897 / 2 397 / 4 497; 5 / 12 / 25; 100 / 300 / 600.
6. `tools/check.mjs` passes on both new pages (nav, phone menu, dialog, RTL) and still passes on `index.html` and `ar.html`; `tools/contrast.mjs` 0 failures; Lighthouse as in section 11.
7. Arabic page: all numbers read left to right, nothing flipped; reviewed by a native reader.
8. The "Tarifs" link works from both home pages (desktop menu, phone menu, footer) and shows as current on the pricing pages.

## 13. Your calls (Ali)

1. **VAT rate.** The plan prints "La TVA est ajoutée sur la facture" with no rate, because the corrected grid says 20 % is expected but not yet checked with the accountant. Say the word and "(20 %)" goes into the HT line and Q1.
2. **Quarterly amounts.** Cards show "Facturé par trimestre : 897 / 2 397 / 4 497 DH HT" (3 × the monthly price). The grid gives the rule, not these figures. OK to print them? And is the yearly plan paid in one payment? The page does not say either way.
3. **The trial button opens the contact form**, with the intro "notre équipe vous recontacte pour ouvrir votre essai". Correct for now (trials opened by hand), or is there a self-service sign-up to link to?
4. **Home page conflicts with the grid.** `index.html` and `ar.html` still advertise Comptabilité, WhatsApp inbox and Voix en darija, and the Arabic page suggests Said answers in Arabic. This plan removes those entries from the nav and footer of the pricing pages only. The home pages need their own clean-up job.
5. **Reading accuracy.** The grid gives 88 % of lines and 76 % of quantities on photos. The FAQ only says "la lecture peut se tromper, surtout sur une photo". Publish the figures or keep it as is?
6. **Plan names in Arabic.** Kept in Latin letters (Atelier, Pro, Marchés). Arabic names are possible if you prefer.
7. **"Pilote" scope.** Only the tender-recommendations row is tagged, as instructed. The grid also says the whole Marchés plan "is sold as a pilot"; a "Pilote" tag on the Marchés card is a one-line change.

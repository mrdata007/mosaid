# Mosaid landing — polishing plan (2026-11-21)

Reviewed on real pixels (Chrome via Playwright) at 1440, 1024 and 390 px: `index.html`, `ar.html`, `tarifs.html`,
`ar-tarifs.html`, `demo.html`, `demande-recue.html`, `legal.html`, plus hover / focus, mega menus, phone menu,
demo dialog (empty submit), Tarifs toggle, FAQ, sliders and the Said tabs.

- Captures: `landing/.ref/polish/` (git-ignored). `<page>-<width>-NN.png` = page slices top to bottom,
  `x-*` = desktop states, `m-*` = phone states. Scripts used: `shoot.cjs`, `shoot2.cjs` in the same folder.
- Baseline before any change: `tools/contrast.mjs` = 0 failures on the four main pages (desktop). No horizontal scroll at any width.
- Nothing in this plan adds a font, a library or a download. All new CSS goes at the END of the named file
  (before the `@media (prefers-reduced-motion)` block when it is a transition) unless a line says "replace".
- Legal line unchanged: only our own words and drawings. The three new icons in item 16 are drawn here.

After the work, re-run for FR and AR, desktop and phone: `tools/contrast.mjs` (0 failures), `tools/check.mjs`,
Lighthouse phone (90+, CLS 0), and one look with JS off and with reduced motion.

**Owner decisions needed before items 6, 12 and 25** are listed at the bottom.

---

## MUST

### 1. Tarifs pages: every icon in the header is missing (blank burger on phones)
- **Where:** `tarifs.html`, `ar-tarifs.html` — announcement bar, nav, mega menus, phone panel.
- **Wrong:** the header `<use>` tags point to another page (`./#i-chev`, `ar.html#i-menu`), which browsers do not load.
  No chevrons on Produit / Solutions, no arrow in the bar, mega menu without icons, and on a phone the burger
  is an empty white box until it is tapped once. `x-fr-tarifs-mega.png`, `m-fr-t-nav-zoom.png`, `tarifs-1440-00.png`.
- **Fix:** the sprite is already inline in both files. In `<use>` tags ONLY (never in `<a href>`):
  - `tarifs.html`: `<use href="./#i-` → `<use href="#i-` (19 places).
  - `ar-tarifs.html`: `<use href="ar.html#i-` → `<use href="#i-` (20 places).
- **Effort:** S. **Check:** burger visible at 390 px before any tap; chevrons flip in RTL. The live site most likely has the same bug.

### 2. Sticky header disappears on white sections
- **Where:** all pages, after the first scroll (`.nav.is-stuck`), desktop and phone.
- **Wrong:** the three white boxes sit on white with no edge; page text shows in the 6 px gaps and above the bar
  (an "é" floats between logo and menu). `x-fr-stuck-nav.png`, `x-fr-apps-next.png`, `m-fr-t-cmp.png`.
- **Fix (`styles.css`):**
  ```css
  .nav.is-stuck .nav__box { border-color: var(--border); box-shadow: 0 6px 20px rgba(14, 14, 20, .08); }
  .nav__box { transition: box-shadow .25s ease, border-color .25s ease; }
  ```
  (The 1 px transparent border already exists, so nothing moves.)
- **Effort:** S. **Check:** CLS 0; header over the dark Said band and the indigo facts band still reads well.

### 3. Arabic hero: the dashboard picture covers the bottom of the button
- **Where:** `ar.html` hero, 1440 px. **Wrong:** button bottom at 605 px, picture starts at 598 px (measured). `ar-1440-00.png`.
- **Fix (`styles.css`, Arabic block):**
  ```css
  @media (min-width: 761px) { html:lang(ar) .hero__inner { min-height: 520px; } }
  ```
- **Effort:** S. **Check:** gap of about 35 px under the button at 1440 and 1024; hero fade on scroll still ends before the picture covers the text.

### 4. Phone menu: the logo row sits on top of the first entry
- **Where:** all pages, 390 px, menu open. **Wrong:** the bar + logo row take 96 px, the panel starts its content at 74 px, so
  "Produit" touches the logo. `m-fr-menu-open.png`.
- **Fix (`styles.css`, phone block):**
  ```css
  .nav.menu-open .announce { display: none; }
  .mpanel { padding-top: 82px; }
  .mpanel .btn { margin-top: 24px; margin-bottom: 8px; }
  ```
- **Effort:** S. **Check:** FR and AR; closing the menu brings the bar back with no jump of the page behind (the nav is fixed).

### 5. Announcement bar: stray spaces before ":" and ","
- **Where:** all four main pages. **Wrong:** the link is a flex row with a 6 px gap, so the hidden-on-phone `<span>` becomes its own
  item: "pilote  : entreprises … grossistes  , rejoignez-nous", and " . سجّلوا" in Arabic. `index-1440-00.png`, `ar-1440-00.png`.
- **Fix (HTML):** wrap the whole sentence in one span, icon stays outside.
  - FR: `<a href="demo.html" data-demo><span>Programme pilote<span class="hide-s">&nbsp;: entreprises du BTP, ateliers et grossistes</span>, rejoignez-nous</span> <svg …></a>`
  - AR: `<a href="demo.html" data-demo><span>برنامج التجربة المبكرة مفتوح<span class="hide-s"> لمقاولات البناء والورشات وتجّار الجملة</span>. سجّلوا مقاولتكم</span> <svg …></a>`
- **Effort:** S. **Check:** 390 px still shows the short version on one line.

### 6. Home and Tarifs do not show the same menus and footer  *(owner decision 1)*
- **Where:** mega menu "Produit", phone panel, footer columns "Produit" and "Intelligence".
- **Wrong:** home lists Comptabilité and "Voix en darija"; Tarifs does not. `x-fr-mega-produit.png` vs `x-fr-tarifs-mega.png`,
  `index-1440-07.png` vs `tarifs-1440-05.png`. A visitor who switches page sees the menu change.
- **Fix:** one list on all four pages. Default (follows the pricing grid): use the Tarifs lists everywhere, and in the
  "Boîte de réception" line use the Tarifs wording "Photos et PDF". If the owner keeps Comptabilité, copy the home lists to Tarifs instead.
- **Effort:** S. **Check:** FR and AR pairs identical item for item.

### 7. Closing bands break badly: "VOTRE PME, EN / ORDRE." and "ESSAYEZ 30 / JOURS."
- **Where:** `.final h2` on `index.html` and `tarifs.html`. `index-1440-06.png`, `tarifs-1440-05.png`.
- **Fix (HTML):** `Votre PME,<br>en&nbsp;ordre.` and `Essayez<br>30&nbsp;jours.` Arabic headings stay as they are (they fit on one line);
  on `ar-tarifs.html` put `&nbsp;` between the number and the word that follows it.
- **Effort:** S. **Check:** 390 px gives "VOTRE / PME, / EN ORDRE." or better, never a lone "EN".

### 8. Feature mock-ups look half empty
- **Where:** `index.html` / `ar.html`, section "Moins de saisie", the four `.mini` drawings. **Wrong:** four short rows, then a blank lower half
  (worse on phones where the picture is 250 px high). `index-1440-02.png`, `index-390-01.png`.
- **Fix (HTML, append inside each `.mini`, after the last row):**
  1. TVA: `<div class="row"><span>Factures de vente</span><b>38</b></div><div class="row"><span>Factures d'achat</span><b>26</b></div>`
     AR: `فواتير البيع` / `38`, `فواتير الشراء` / `26`.
  2. Appel d'offres (one row only, the calendar is tall): `<div class="row"><span>Bordereau des prix</span><span class="pill">12 lignes</span></div>`
     AR: `جدول الأثمان` / `12 سطراً`.
  3. Stock: `<div class="row"><span>Peinture blanche · seau</span><b>42</b></div><div class="row"><span>Sable · m³</span><b>18</b></div>`
     AR: `صباغة بيضاء · سطل` / `42`, `رمل · م³` / `18`.
  4. Pointage: `<div class="row"><span>Absents</span><b>2</b></div><div class="row"><span>Signé par le chef de chantier</span><span class="pill">07:42</span></div>`
     AR: `الغائبون` / `2`, `وقّعه رئيس الورش` / `07:42`.
- **Fix (`styles.css`):** `.mini .row:last-child { border-bottom: 1px solid var(--paper); }` and, so the picture can never stretch the card,
  `.feat__pic { min-height: 0; } .mini { min-height: 0; overflow: hidden; }`.
- **Effort:** M. **Check:** the four cards keep one height at 1440 and 1024 (if the calendar card grows, drop its new row);
  RTL numbers stay on the left; contrast of the new pills.

### 9. Trade stories: a hole between the sentence and the bullet list
- **Where:** `#metiers` slider, desktop. **Wrong:** 30 px text, then 300 px of nothing, then small bullets. `index-1440-05.png`, `x-fr-story2.png`.
- **Fix (`styles.css`):**
  ```css
  .story__big { font-size: clamp(24px, 2.5vw, 36px); line-height: 1.2; max-width: 620px; }
  .story ul { gap: 12px; font-size: 16px; padding-top: 22px; border-top: 1px solid var(--border); }
  @media (min-width: 761px) { html:lang(ar) .story__big { font-size: 30px; } }
  ```
- **Effort:** S. **Check:** phone keeps 24 px (existing rule) and no line above the list looks odd there; AR line height.

### 10. "Conçu par…" cards: white panel is half empty, text stuck at the top
- **Where:** `#apps` slider. `index-1440-06.png`, `x-fr-apps-next.png`.
- **Fix (`styles.css`):**
  ```css
  .app__card { grid-template-rows: auto auto 1fr; min-height: clamp(140px, 11.5vw, 166px); }
  ```
  (The description already has `align-self: end`, so it and its arrow drop to the bottom edge; more of the texture shows.)
- **Effort:** S. **Check:** two-line titles ("Fabrication et poste de travail") at 1024; AR.

### 11. Demo form: uneven fields
- **Where:** dialog on all pages and `demo.html`. **Wrong:** the select is 43 px high, inputs 48 px; in the last row the long label wraps
  and pushes its field 21 px lower than its neighbour; "Choisir…" is darker than the other placeholders. `x-fr-dialog-errors.png`, `demo-1440-00.png`.
- **Fix (`styles.css`):**
  ```css
  .form input, .form select { height: 48px; padding-block: 0; }
  .form select:invalid { color: #6F7186; }
  @media (min-width: 761px) {
    .form .two { grid-template-rows: auto auto auto; row-gap: 6px; }
    .form .two > .fld { grid-row: span 3; grid-template-rows: subgrid; }
    .form .two .fld__l { align-self: end; }
  }
  ```
- **Effort:** S. **Check:** error messages still line up under their own field; AR dialog; run `tools/form-e2e.mjs`.

### 12. Footer: logo not on the grid, legal line lost  *(owner decision 4 for the address line)*
- **Where:** all pages. **Wrong:** the logo file has 6.35 % of empty space on each side and 22 % above and below, so the logo starts
  21 px to the right of the columns and floats above the legal text; the legal block is 12 px text stuck next to it; no contact. `index-1440-07.png`, `index-390-05.png`.
- **Fix (`styles.css`):**
  ```css
  .foot__base { justify-content: space-between; border-top: 1px solid var(--border); padding-top: 28px; margin-top: clamp(40px, 4.4vw, 64px); }
  .foot__base img { margin-inline-start: calc(-0.0635 * clamp(220px, 23.3vw, 336px)); margin-block: calc(-0.1 * clamp(64px, 6.7vw, 97px)); }
  .foot__legal { font-size: 13px; padding-bottom: clamp(8px, 1vw, 14px); }
  .foot__legal nav { font-size: 13px; flex-wrap: wrap; gap: 6px 18px; }
  .foot__legal nav a:hover { text-decoration: underline; text-underline-offset: 3px; }
  @media (min-width: 761px) { .foot__legal { text-align: end; justify-items: end; } }
  @media (max-width: 760px) { .foot__base img { margin-inline-start: -15px; } }
  ```
- **Fix (HTML, four pages):** first link in the legal nav: `<a href="mailto:contact@mosaid.ma">contact@mosaid.ma</a>` (wrap it in `<bdi>` on the Arabic pages).
- **Effort:** S. **Check:** left edge of the "m" equals the left edge of "Produit" (FR) / right edge in AR (the logo itself is not mirrored); CLS (image keeps its width/height attributes).

---

## SHOULD

### 13. Phone headings break into four ragged lines
- **Where:** `.h2` with a forced `<br>`: "Fait pour ceux…", "Moins de saisie…", "Vos outils…", and `.h2.built` (six lines). `index-390-00.png`, `index-390-03.png`, `index-390-04.png`.
- **Fix (HTML, FR and AR):** put a space before each `<br>` inside an `.h2` (today "construisent,<br>fabriquent" has none).
- **Fix (`styles.css`, phone block):** `.h2 br { display: none; }` `.h2.built { font-size: 30px; line-height: 1.08; hyphens: manual; -webkit-hyphens: manual; }`
- **Effort:** S. **Check:** "Moins de saisie. Plus de terrain." still splits at the full stop (balance does it); AR headings.

### 14. Orphan words ("bientôt." alone on its line)
- **Where:** connectors lead, hero sub, card texts, Tarifs leads. `index-1440-03.png`, `index-390-03.png`.
- **Fix (`styles.css`):** `.lead, .hero__sub, .feat__text p, .tab__body p, .story li, .tf-lead, .plan__who, .steps__text, .extra p, .q p { text-wrap: pretty; }`
  and `.center .lead { max-width: 680px; }`.
- **Fix (HTML):** FR `WhatsApp&nbsp;:&nbsp;bientôt.` — AR `واتساب:&nbsp;قريباً.`
- **Effort:** S. **Check:** older browsers simply ignore `text-wrap`.

### 15. French typography sweep
- **Where:** `index.html`, `tarifs.html`, `demo.html`, `legal.html`, `demande-recue.html`, user-visible strings in `form.js`.
- **Wrong:** straight and curly apostrophes are mixed (index: 34 straight, 3 curly; tarifs: 79 straight); most "?" ":" ";" "!" have a normal space
  before them, so they can fall alone at a line start (index: 33 places); "TVA 20 %", "8 / 10", "104 %" likewise.
- **Fix:** in visible text and in `content=""` / `aria-label` / `placeholder` values: `'` → `’`; the space before `? ! ; :` and before `%` → `&nbsp;`;
  inside « » → `«&nbsp;…&nbsp;»`; between a number and "DH", "jours", "mois" → `&nbsp;`. Never touch URLs, `id`, `class`, `pattern`, or JS code.
  Use U+00A0 only (the narrow space may be missing from the font subset).
- **Effort:** M (mechanical; good job for the routine worker with a diff review). **Check:** `git diff --word-diff`; the form still posts; contrast unaffected.

### 16. Sector tiles repeat the same four icons
- **Where:** "Fait pour ceux qui construisent…" grid. **Wrong:** helmet, ruler, gear and truck each appear twice. `index-1440-01.png`.
- **Fix (HTML, all four sprites so they stay identical):** add three symbols (rendered and checked: `x-new-icons.png`)
  ```html
  <symbol id="i-bricks" viewBox="0 0 24 24"><path d="M3 5h18v14H3zM3 9.7h18M3 14.3h18M9 5v4.7M15 9.7v4.6M9 14.3V19"/></symbol>
  <symbol id="i-roller" viewBox="0 0 24 24"><path d="M4 4h13v5H4zM17 6.5h3v5.5h-8v3"/><rect x="10.5" y="15" width="3" height="6" rx="1"/></symbol>
  <symbol id="i-wrench" viewBox="0 0 24 24"><path d="M15.5 4.5a4.5 4.5 0 0 0-5.6 5.6L4 16l4 4 5.9-5.9a4.5 4.5 0 0 0 5.6-5.6l-2.8 2.8-2.5-.7-.7-2.5z"/></symbol>
  ```
  Then: Négoce et gros → `i-cash`, Gros œuvre → `i-bricks`, Second œuvre → `i-roller`, Ateliers → `i-wrench` (same order in `ar.html`).
  In the connectors band give ChatGPT `i-chat` so it no longer shares Claude's `i-spark`.
- **Effort:** S. **Check:** icons are not mirrored in RTL (correct for these).

### 17. Connector tile "Chèques" is white on lilac (unreadable)
- **Where:** connectors marquee, 10th tile. **Wrong:** two colour rules hit the same tile. `index-1440-04.png`.
- **Fix (`styles.css`, right after the existing `.ctile:nth-child(4n+2)` rule):**
  `.ctile:nth-child(4n+2) { color: var(--ink); } .ctile:nth-child(4n+2) .icon { color: var(--indigo); }`
- **Effort:** S. **Check:** all 12 tiles by eye (the band is `aria-hidden`, so the contrast tool does not see it).

### 18. Focus ring invisible on dark and indigo bands; buttons have no pressed state
- **Where:** Said band, facts band, closing band, Tarifs trial band; all buttons. `x-fr-tab2.png`, `x-fr-focus-nav.png`.
- **Fix (`styles.css`):**
  ```css
  .ai :focus-visible, .facts :focus-visible, .final :focus-visible, .tf-trial :focus-visible { outline-color: #fff; }
  .btn:active { transform: translateY(1px); }
  .btn--dark:active { background: #000; }
  .btn--light:active { background: #CFCBFF; }
  .arrows button:active { background: var(--indigo-100); }
  .btn { transition: color .2s ease, background-color .2s ease, border-color .2s ease, transform .1s ease; }
  ```
  Keep the existing `.asksaid__bar:focus-visible` rule after these (it sits on a light panel and needs its dark ring).
- **Effort:** S. **Check:** keyboard walk through the whole page in FR and AR; reduced motion.

### 19. Small radii are all different
- **Where:** announcement bar 10 px, mega links 12 px, close button 10 px, footer links 9 px, stamp card 16 px next to 14 px cards.
- **Fix (`styles.css`):** `.announce a, .mega a, .x, .foot ul a { border-radius: var(--r-s); }` `.story__pic .stamp { border-radius: 14px; }`
- **Effort:** S. **Check:** none beyond a look.

### 20. Tarifs "Options et conditions": prices do not line up across the four cards
- **Where:** `.extras`, desktop. **Wrong:** one title wraps to two lines and the fourth "price" is smaller. `tarifs-1440-04.png`.
- **Fix (`tarifs.css`):**
  ```css
  @media (min-width: 1101px) { .extra h3 { min-height: 2.5em; } html:lang(ar) .extra h3 { min-height: 3em; } }
  .extra__price { min-height: 1.4em; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
  .extra__price--text { font-size: clamp(20px, 1.7vw, 24px); }
  ```
- **Effort:** S. **Check:** AR; 1024 (two columns).

### 21. Tarifs table: "not included" dashes are faint, "Revenir aux formules" arrow points the wrong way
- **Where:** `.cmp`, heading row. `tarifs-1440-02.png`, `tarifs-1440-01.png`.
- **Fix (`tarifs.css`):**
  ```css
  .cmp__no { display: inline-block; width: 14px; height: 2px; border-radius: 2px; background: #9092A6; font-size: 0; vertical-align: middle; }
  .cmp__pick .cmp__no { background: #7C7E94; }
  .tf-compare .head-row .link-arrow .icon, [dir="rtl"] .tf-compare .head-row .link-arrow .icon { transform: rotate(-90deg); }
  .tf-compare .head-row .link-arrow:hover .icon, [dir="rtl"] .tf-compare .head-row .link-arrow:hover .icon { transform: rotate(-90deg) translateX(3px); }
  ```
- **Effort:** S. **Check:** the dash is decorative (`aria-hidden`, a hidden "Non inclus" follows); phone table.

### 22. Phone: the "Ask Said" bar cuts its own sentence ("Demandez n'importe quoi à …")
- **Where:** `index.html`, Said panel, 390 px. `index-390-03.png`.
- **Fix (HTML, FR only):** `<span class="asksaid__label"><span class="hide-s">Demandez n’importe quoi à Said</span><span class="only-s">Demandez à Said</span></span>`
- **Fix (`styles.css`):** `.only-s { display: none; }` and in the phone block `.only-s { display: inline; }`.
- **Effort:** S. **Check:** the Arabic label already fits; screen readers get one of the two, never both.

### 23. Spacing rhythm: one section has almost double the top space
- **Where:** `#metiers` ("Un outil, trois métiers"): 152 px above the title at 1440 against 89 px for every other section. `index-1440-04.png` / `-05.png`.
- **Fix (`styles.css`):** replace the last line of the file with `#metiers { padding-top: clamp(56px, 7.4vw, 107px); }`.
- **Effort:** S. **Check:** anchor jumps from the menu still land with the title clear of the header.

---

## NICE

### 24. Phone hero: big gap, tiny picture; cards without hover
- **Where:** `index.html` / `ar.html`, 390 px: 93 px of nothing between the button and the picture; picture text about 5 px. `index-390-00.png`.
- **Fix (`styles.css`, phone block):** `.hero__inner { min-height: 480px; }` `.shot { width: 760px; zoom: .45; }`
- **Also (desktop):** `.feat, .extra { transition: border-color .2s ease; } .feat:hover, .extra:hover { border-color: #B9BACB; }`
- **Effort:** S. **Check:** AR phone hero (taller lines) keeps at least 32 px under the button; picture is exactly 342 px wide, no side scroll; hero scroll fade.

### 25. Small pages feel unfinished  *(owner decision 3)*
- **Where:** `demo.html`, `demande-recue.html`, `legal.html`. `demo-1440-00.png`, `legal-1440-00.png`, `recue-1440-00.png`.
- **Wrong:** the form title is expanded type on the page but normal type in the dialog; `legal.html` shows "En préparation." under
  Mentions légales, has inline styles and no way back except the logo; none of the three has the footer legal line.
- **Fix:** `.demo-page h1, .demo-page .h2 { font: 600 28px/1.1 var(--head); font-stretch: 100%; letter-spacing: 0; }`; add under `<main>` on the three
  pages a one-line footer reusing `.foot__legal` (legal links + © line), and on `legal.html` a `.link-arrow` "Retour à l’accueil" at the top.
- **Effort:** S. **Check:** Arabic versions of these pages if they exist; contrast on `--paper` ground.

---

## Owner decisions

1. **Does the home page still sell "Comptabilité"?** The grid says accounting (general ledger, accountant export) is not sold. Home still uses the
   word in the hero sentence, mega menu, moving strip, facts band ("compta"), the card "Comptabilité marocaine", the footer and the meta description;
   Tarifs has already dropped it. Suggested wording if it goes: "Ventes, achats, stock, chantiers et marchés publics au même endroit." and "TVA du mois" for the card. Item 6 waits on this.
2. **Other claims to confirm against the grid:** microphone icons in the hero mock-up and the Said bar (voice chat is not sold); "24/7 Votre assistant";
   "Pointage par visage" (the grid only lists face login on shared devices); the "Banque" tile in the connectors band (no bank link in the grid); "18 applications".
3. **Mentions légales** still reads "En préparation." Company name, legal form, RC, ICE and address are needed before more people see the site.
4. **Footer contact:** OK to show `contact@mosaid.ma` (item 12)? A city or phone line would add trust if there is one to show.
5. **Live site:** item 1 is very likely broken on mosaid.ma today; say if it should ship alone, ahead of the rest.

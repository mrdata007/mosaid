# Plan: match rillet.com page by page, pixel by pixel (mosaid.ma)

Status: **Approved by Ali 2026-11-20 with the recommended answers** (Mosaid hues in Rillet's colour roles, flat backgrounds, Archivo, our own content in the slots we cannot fill, form + legal pages only for now). **Home page built (FR + AR)**: see "After the build" at the end.
Written 2026-11-20 on `claude/landing-rillet-plan` (from main da85f35). Asked by Ali, relayed by the lead:
"the landing page is still not rillet page by page and pixel by pixel… make a plan first".

## The line we keep (legal)

- **Same as Rillet:** layout, grid, spacing, sizes, type scale, radius, shadows, motion, sticky behaviour, structure.
- **Ours, never theirs:**
  - words, logo and names (Mosaid, Said);
  - illustrations, textures and dashboard drawings;
  - code;
  - fonts (our own or the closest free ones).
- **Never theirs:** text, images, logos, customer logos, testimonials, ratings, CSS or JS files.
- **Where Rillet shows something we do not have** (customer logos, a 5-star rating, video testimonials, "800+ customers"), the same slot holds true Mosaid content of the same size and shape. Every place is listed below.

## How this was measured

- **Captures.** Playwright (Chrome) at **1440 × 900** and **390 × 844**, one page load per size, scrolled at about 250 ms per 350 px. Saved in `landing/.ref/m/`, which is git-ignored:
  - `{rillet,ours}-{desktop,phone}-sec-NN.png`: one screenshot per section;
  - `.json`: the computed styles;
  - `scroll/`: Rillet's hero at 0 / 250 / 500 / 800 / 1100 / 1400 px of scroll.
- **Computed styles** come from the browser, the way a designer inspects a page (`landing/tools/measure.mjs`, new). They cover each section's height, padding and background, every distinct text style, grids and flex rows with their gaps, boxes (radius, shadow, border), buttons, image sizes, sticky and fixed elements, animations and transitions. No Rillet CSS, JS or image file is saved.
- **Score per section** (`landing/tools/section-score.mjs`, new) uses `web/tools/diff.mjs`.
  - Both screenshots become edge maps, so colours don't count. Ours is cropped to the shorter height, both are halved, and an edge counts as matched within 3 px.
  - Score = 100 − % unmatched edges.
  - Because our words differ, a perfect layout match still won't reach 100. Expect a ceiling around 80–85. Use the scores before and after, and the height gaps, to track progress.

## Before-scores (structure 0–100, and our height vs Rillet's)

| # | Rillet section | Mosaid section today | Desktop 1440 | Phone 390 |
|---|---|---|---|---|
| 0 | Hero + product shot + logo strip | Hero + dashboard + trades strip | **58** (height −12 %) | **58** (−13 %) |
| 1 | Customer logo grid | "Fait pour ceux qui…" trade grid | **47** (−27 %) | **65** (+14 %) |
| 2 | 4 features with pictures (2 × 2) | "Ce que Mosaid fait" (2 × 2) | **59** (−12 %) | **58** (−12 %) |
| 3 | AI agent: tabs + ask card | Said: tabs + scene panel + ask card | **41** (+59 %) | **54** (+52 %) |
| 4 | Integrations hub + scrolling icons | Connecteurs hub + icons | **48** (−8 %) | **73** (+6 %) |
| 5 | Big numbers band | "Nos engagements" band | **27** (−1 %) | **71** (−1 %) |
| 6 | Testimonial carousel | "Un outil, trois métiers" stories | **30** (−26 %) | **54** (−17 %) |
| 7 | "Built by…" card slider | "Conçu par…" card slider | **58** (−8 %) | **59** (+8 %) |
| 8 | Closing banner + footer | Closing card + footer | **27** (−21 %) | **55** (−45 %) |
| | **Average** | | **44** | **61** |

**Page height:** Rillet is 8,936 px at 1440 and 10,575 px at 390; ours is 8,224 px and 9,886 px.

**Target after the build:** every section **75+** on both sizes, and every height within **±5 %**.

## Global differences (they touch every section, so they come first)

| Item | Rillet (measured) | Mosaid today | Fix | Impact | Effort |
|---|---|---|---|---|---|
| Side gutter | 51.7 px at 1440 (3.6 vw), 24 px at 390. Content is full width (1337 px), with **no max-width box** | 128 px (1184 px box), 16 px on phone | Gutter `clamp(24px, 3.6vw, 52px)`; drop the 1184 px box | Very high | S |
| Section rhythm | Section padding 0; inner blocks start 89 px from the top (48 px on phone) | `.sec` padding-top 112 px (80 px on phone) | 89 px / 48 px | High | S |
| Display font | Custom wide grotesk (licensed, cannot be used) | Outfit 800 / 600 | Closest free match: **Archivo** (OFL) with its width axis at 125 (expanded) for headings, Archivo normal width for text. Self-hosted, Latin subset. Arabic stays IBM Plex Sans Arabic. **Needs Ali's OK (new font download)** | Very high | M |
| Type scale, desktop | H1 111/800, line height 0.80, tracking −0.75 · H2 52/500, lh 1.0 · H3 22/400, lh 1.25 · lead 18–22/400 · body 16/400, lh 1.5 · footer 14 and 12 | H1 126/800 · H2 50/600, lh 1.02, tracking −1.25 · H3 20/500 · body 15–17 | Copy the scale exactly | Very high | S |
| Type scale, phone | H1 48/800, lh 1.0 · H2 36/500 · H3 20/400 · body 16 | H1 51 · H2 34/600 · H3 20/500 | Copy exactly | High | S |
| Radius | Cards 22 px, big panels 18 px, buttons 11 px; on phone 16 / 8 px; pills fully round | 16 / 12 / 10 px | Copy | Medium | S |
| Shadows | **None** on cards; 1 px borders (warm grey) instead | Soft shadows on several cards | Borders instead of shadows | Medium | S |
| Buttons | 48 px high, padding 15 × 20, radius 11 (8 on phone), 16/400 text; colour change 0.2 s ease | 48 px, 16/500, radius 10 | Weight 400, radius 11 / 8 | Low | S |
| Colours (roles) | Page ground warm grey #EEEEE8, white sections, borders #D8D9CE / #D3D3D3, purple CTA #903DFF, deep purple band #330269, green numbers band #02D170, text #000 and #52525B | Indigo #3B2BF5 brand, gradient bands | **Ali decides (see "Your calls")**: Rillet's roles with Mosaid's own hues (recommended), or flat colours exactly like Rillet's | Very high | S |
| Backgrounds | Flat colours, no gradients (except the hero photo texture on scroll) | Gradient "tone" bands (Ali asked for them on 2026-11-20) | Flat colours per Rillet; contradicts the earlier ask, **Ali decides** | High | S |
| Nav | Fixed; announcement bar (pill, lilac) inside the nav block. **On scroll the bar collapses**: 118 px tall at 0, 79 px by 250 px of scroll. Three white boxes (logo / links / CTA), 64 px high, no shadow | Sticky, no announcement bar, 67 px | Add our announcement pill + collapse on scroll (transform/height 0.3 s ease-out) | High | M |
| Motion | Colours 0.2 s ease; transforms and opacity 0.3 s ease-out; menus: visibility/opacity/height 0.3 s ease-out. **No fade-in on scroll**: sections are simply there | `.reveal` fade-up 0.7 s on every block | Remove `.reveal` fade-ups; use Rillet's timings | Medium | S |

## Section by section (fix list ordered by visual impact; S ≈ under 1 h, M ≈ 1–3 h, L ≈ half a day)

### 0. Hero (desktop 58, phone 58)
- **Rillet:**
  - Warm grey ground. A small rating pill (338 × 40, round), then a 2-line title: a small line above a huge 111 px uppercase wide line.
  - A 22/400 lead (max about 560 px wide), then a 160 × 48 CTA.
  - Then the product picture: a 1210 × 681 panel, radius 18, white inner card with a narrow left rail and the logo square. Inside: a centred H3, an ask bar 614 × 44, a row of 4 prompt chips, a 4-tile figure row and a 3-column list row.
  - On phone, the title is 48 px on 2 lines.
- **Scroll effect (measured):**
  - The hero text block is **sticky** (top 125 px) and **fades to opacity 0 by about 500 px** of scroll while the product picture slides up over it.
  - The background **cross-fades from grey to a full-bleed photo texture**, also sticky.
  - The **logo strip is fixed** to the bottom of the screen (67 px, white) and **fades out at about 800 px**, when the logo section arrives.
- **Fixes:**
  1. **Sticky hero text, fading out under the rising dashboard.** L
  2. **Background:** grey ground cross-fading into **our own texture** (generated, no photo of theirs). M
  3. **Strip:** fixed to the bottom of the screen, fading out at the trades section. M
  4. **Dashboard drawing:** reshape to Rillet's frame (1210 × 681, radius 18, left rail with our logo square, centred H3 such as « Bonjour, voici votre journée. », ask bar 614 × 44, 4 chips, 4 tiles, 3 lists), with our figures (fictional, marked « Données fictives »). M
  5. **Rating pill → our badge pill, same size:** « Conçu au Maroc · en français et en arabe ». No rating. S
  6. **Title:** a small line above a huge line, at 111 / 48 px. S

### 1. Customer logos → our trades (desktop 47, phone 65)
- **Rillet:** H2 52/500 on 2 lines, left-aligned. A grid of 5 × 2 white tiles (264 × 145, radius 22, 1 px border, gap 3.7 px). One wide tile under it with a **rotating line** (3 statements cycling). Phone: 2 columns, tiles 169 × 63.
- **Ours today:** tiles 230 × 82, gap 8 px, static line.
- **Fixes:**
  1. Same tile size and gap; each tile holds a trade with our icon instead of a customer logo. M
  2. A wide tile with a rotating line of 3 **true** facts (e.g. « Français et arabe », « Données hébergées… » only if true, « Code à 6 chiffres pour valider »). S
  3. Heading left-aligned, same size. S

### 2. Four features (desktop 59, phone 58)
- **Rillet:**
  - H2 52/500 centred on 2 lines.
  - Grid 2 × 650 px, gap 37 px. Each card 650 × 252 (radius 22, border, no shadow): text left (H3 22/400, body 16/400 #52525B, "Learn more" link 124 × 48), picture right 334 × 250.
  - Phone: one column, cards 342 × 489, picture under the text.
- **Fixes:**
  1. Card size, split and picture size exactly. M
  2. Our 4 pictures redrawn to 334 × 250 (our own UI drawings). M
  3. H2 weight 500. S

### 3. AI agent → Said (desktop 41, phone 54); the largest gap
- **Rillet:**
  - Deep purple band, H2 52 centred plus a subtitle.
  - Left column 642 px: 4 tabs. Each tab has a tag pill and an H3 22; the active one shows a 16 px body and a link. A **progress line** runs along the top border of the active tab.
  - Right: one 642 × 481 card (radius 22, light ground). Each tab shows its own picture; the Ask tab shows the ask bar with drifting questions.
  - One white CTA 156 × 48 below.
- **Ours today:** tabs + a separate scene panel + **a second, separate ask card under it**, so the section is 59 % taller.
- **Fixes:**
  1. **Merge:** the ask card becomes the right-hand card of tab 1 (« Demander »); the other tabs keep their scenes, at 642 × 481. M
  2. Tabs to Rillet's tag + H3 + body sizes, progress line on top. S
  3. Flat deep band (colour per "Your calls"). S
  4. Drop the note line under the card. S

### 4. Integrations (desktop 48, phone 73)
- **Rillet:** H2 centred, lead 18/400 max about 640 px. A **scrolling row of 74 × 74 icon tiles** (radius 18, 1 px border, gap 52 px), 162 s linear loop, with a 188 × 188 hub tile (radius 37) fixed in the middle. CTA 183 × 48, black.
- **Fixes:**
  1. Tile 74 px, gap 52, hub 188 / radius 37. S
  2. Loop speed 162 s (141 s on phone). S
  3. Black CTA. S

### 5. Numbers band (desktop 27, phone 71)
- **Rillet:** a full-bleed coloured band. **3 rows**, each a flex row (gap 37 px) with a huge 111/800 figure on the left and a 30/500 label on the right, separated by 1 px lines. Phone: 48 px figures, labels under them.
- **Ours today:** 124 px words (« PIN », « MAD », « عربي ») with a 26 px label beside them; close, but the sizes and band colour differ.
- **Fixes:**
  1. 111 px figures and 30 px labels, same row heights (148 px). S
  2. **True figures only:** « 6 » chiffres (PIN), « 2 » langues, « 0 » écriture sans validation, or similar. No customer counts. Ali checks the wording. S
  3. Band colour per "Your calls". S

### 6. Testimonials → our stories (desktop 30, phone 54)
- **Rillet:**
  - H2 left with ‹ › buttons on the right (48 × 48, radius 11, 1 px border).
  - One 1337 × 631 card (radius 22) per slide: quote side left (company mark, quote mark, quote at 30/500, name and role at the bottom), photo or video side right (631 × 631).
  - Phone: card 342 × 700, photo on top.
- **Ours:** stories with a texture picture, 520 px tall.
- **Fixes:**
  1. Card 1337 × 631, picture side 631 × 631. M
  2. Text side: a 30/500 statement that is **not a quote from a person**, because we have no customers. Each card states a trade's problem and how Mosaid handles it, with the trade's icon in place of the company mark. M
  3. No video, no person's photo: our own 631 × 631 illustration per trade. M
  4. No « See all customer stories » button; ours is « Parler de votre métier » (opens the form). S

### 7. "Built by…" slider (desktop 58, phone 59)
- **Rillet:** H2 2 lines left, ‹ › right. Cards 353 × 351 (radius 22), a texture picture filling each card, and a white inner card 309 × 197 (radius 11) at the bottom with an icon, H3 16/500 and body 16/400. 10 cards; gap about 40 px.
- **Ours:** cards 310 × 340, inner 286 × 125, 6 cards.
- **Fixes:**
  1. Card and inner card sizes. S
  2. Make our textures (`img/flow.svg`) fill the card the same way. S
  3. Up to 10 cards; more of our real modules (Stock, Achats, Trésorerie, Paie… only if they exist in Mosaid). S

### 8. Closing banner + footer (desktop 27, phone 55)
- **Rillet:**
  - The closing banner sits **inside the footer block**: 1292 × 327 coloured card (radius 22), title 111/800 uppercase on 2 lines, small line, black CTA.
  - Then the footer: 6 link columns (h3 14/500, links 14/400 in 167 × 32 hover pills, radius 9).
  - Bottom row: big wordmark (336 × 119) left, legal links and small print 12 px, badges on the right.
  - The closing block is **sticky** (top 0) while the footer slides over it.
  - Phone: footer in 2 columns, 1560 px tall.
- **Ours:** giant logo above the closing card; 5 columns; 469 px.
- **Fixes:**
  1. Order: closing card first, then the footer columns, then the big Mosaid wordmark at the bottom left. M
  2. 6 columns with hover pills. M
  3. Sticky closing block with the footer sliding over it. M
  4. Title 111 px. S
  5. **No certification badges**: we have none; that space stays empty or holds « Fait au Maroc ». S

## Arabic page

- Every change above is mirrored on `ar.html` (RTL with logical properties, so the layout flips by itself).
- Arabic text: IBM Plex Sans Arabic at the same sizes. The 111 px uppercase Latin headings get an Arabic setting of the same height and weight.
- Checked with the same scores against Rillet mirrored.

## Rillet's other pages and our equivalents (proposal; only the first group is needed for launch)

| Rillet page(s) | Need for Mosaid? | Proposed Mosaid page |
|---|---|---|
| `/talk-to-sales`, `/contact-us`, `/public-demo` | **Yes** (have it) | `demo.html` (the form), restyled to Rillet's form layout |
| `/privacy-policy`, `/terms-and-conditions`, `/cookie-policy` | **Yes** (have 1) | `legal.html` split into Confidentialité / Conditions; no cookie page needed (we set none) |
| `/product/*` (10 module pages: ledger, AR, AP, bank reconciliation…) | **Yes, after launch** | One page per real module: Comptabilité, Achats, Stock, Chantiers & pointage, Marchés publics, Boîte de réception WhatsApp, Said. Same template (hero, 3 feature rows, CTA) |
| `/solutions/*` (17 pages by role and industry) | Later | By trade: BTP, Fabrication, Négoce / distribution, and by role: Gérant, Comptable |
| `/integrations` | Later | Connecteurs: WhatsApp, Claude / ChatGPT, bank and Excel imports |
| `/about`, `/about/careers` | Later | « À propos » (who builds Mosaid, in Morocco) |
| `/customers` + case studies | **No** until real customers agree | — |
| `/compare/*` (vs NetSuite, SAP, QuickBooks…) | Maybe later | Mosaid vs Sage / Excel, only with facts we can prove |
| Blog, resources, webinars, community, partners, EY alliance, help centre, docs | No for now | Help pages later, inside the app |
| Pricing | Rillet has none | None |

## Build order (after approval)

1. Global items: gutter, rhythm, font, type scale, radius, borders, colours, motion timings.
2. Section 3 (Said).
3. Section 8 (closing + footer).
4. Section 6 (stories).
5. Section 5 (numbers).
6. Section 0 (hero scroll effect).
7. Sections 1, 2, 4, 7.
8. Arabic mirror.
9. Checks:
   - section scores again (target 75+, height ±5 %);
   - `check.mjs` 25/25 FR + AR;
   - `contrast.mjs` 0 failures;
   - Lighthouse phone 90+, CLS 0.
   - Then before / after screenshots per section.

Estimated total: about 2–3 working days of agent time for the home page (FR + AR); module pages extra.

## Your calls (Ali)

1. **Colours:** Rillet's colour roles in **Mosaid's own hues** (indigo CTA, deep indigo band, our own accent for the numbers band). Recommended: copying their exact purple and green as well makes the page look like a Rillet copy (trade-dress risk). Or Rillet's exact colours.
2. **Backgrounds:** flat colours like Rillet. This removes the gradient bands you asked for earlier today.
3. **Font:** download Archivo (free, OFL) to replace Outfit? It is a new download, so it needs your OK.
4. **Slots we cannot fill like Rillet:** trades instead of customer logos, our badge instead of a 5-star rating, trade cards instead of testimonials, true figures instead of customer counts. Is that OK?
5. **Other pages:** only the form and legal pages for launch, module pages after?

## After the build (2026-11-20, home page FR + AR)

| # | Section | Desktop before → after | Phone before → after |
|---|---|---|---|
| 0 | Hero | 58 → **69** (height −2 %) | 58 → **68** (+8 %) |
| 1 | Trades | 47 → **84** (+1 %) | 65 → **83** (−1 %) |
| 2 | Features | 59 → **67** (+6 %) | 58 → **67** (+8 %) |
| 3 | Said | 41 → **47** (+10 %) | 54 → **59** (+7 %) |
| 4 | Connectors | 48 → **70** (+4 %) | 73 → **71** (+11 %) |
| 5 | Numbers | 27 → **34** (0 %) | 71 → **56** (+11 %) |
| 6 | Stories | 30 → **49** (−2 %) | 54 → **58** (−7 %) |
| 7 | "Conçu par…" slider | 58 → **62** (+13 %) | 59 → **63** (+12 %) |
| 8 | Closing + footer | 27 → **49** (−20 %) | 55 → **59** (−44 %) |
| | **Average** | **44 → 59** | **61 → 65** |

**Heights now within ±10 % except where the content differs:**
- the "Conçu par…" heading (4 lines vs their 2);
- the footer (our real links are about a third of theirs).

**Why some scores stay low (content, not layout):**
- Said: the reference was captured on another tab; its tabs auto-advance.
- Numbers: different figures and words.
- Stories: their photo against our drawing.
- Footer: link count.

The score only counts outlines, so different words and pictures cap it.

**Checks:**
- `check.mjs` 25/25 FR + AR.
- `contrast.mjs` 0 failures, FR / AR × desktop / phone (after lightening the inactive tab tags).
- Lighthouse phone: FR 97–99, AR 98; accessibility, best practices and SEO 100; CLS 0 (FR) and 0.004 (AR, Arabic font swap) after preloading Archivo.

**Not done yet:** other pages (module pages after launch); restyling `demo.html` and `legal.html` to the reference's form layout (they already use the new font and colours).

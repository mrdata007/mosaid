# replica-spec — measured numbers of the copied screens

One `<screen-id>.json` per screen (same id as the catalogue line in `replica/odoo-catalogue/`).
**Numbers and CSS values only: no text content, no company data.** Transcribed from the catalogue's
`<ID>.metrics.json` where one exists, else from the measured lines of `00-global.md` / `<app>.md`.

```json
{
  "id": "V-01-devis-list",
  "source": "ventes.md V-01 + V-01-devis-list.metrics.json",
  "viewport_css": { "width": 1280, "height": 631 },
  "dpr": 1.5,
  "route": "/a/ventes/devis",
  "setup": { "routes": { "/v1/op/me.permissions": { "data": ["sales.view"] } } },
  "masks": [{ "x": 0, "y": 140, "width": 1280, "height": 491 }],
  "elements": {
    ".o-navbar": { "y": 0, "height": 46, "fontSize": 14, "fontWeight": 400, "lineHeight": 21 }
  }
}
```

| Field | Meaning |
|---|---|
| `viewport_css`, `dpr` | The frame the reference was measured in (Ali's screen: 1280 × 631 CSS at 1.5; 575 high with the info bar). The tests open our screen in this frame. |
| `route` | Our route that shows the same screen. |
| `setup.routes` | Invented answers for `/v1/*` paths while the screen is measured (bodies as the API sends them). |
| `masks` | Data regions (names, amounts, dates) ignored by the edge diff, CSS px of the frame. |
| `elements` | CSS selector of OUR screen → measured numbers of the matching reference element. |

Metric keys (all numbers, CSS px unless said):
`x`, `y`, `width`, `height`, `paddingInline` (inline-start), `paddingBlock` (top), `gap` (column gap),
`radius` (start-top corner) — **±1 px**; `fontSize`, `fontWeight`, `lineHeight` — **exact**;
`borderWidth` (widest side) — compared as "1 px CSS" (Chrome reports 0.667 for 1 device px at 150 %).

## The three gates (plan W-D4)

1. **Numbers** — `e2e/replica.spec.ts` opens each spec's route in its frame and compares (`tools/metrics.ts`). Decides.
2. **Edges** — `npm run diff -- <id>`: renders our screen with `VITE_REPLICA=1`, scales it to the reference
   (`replica/screens/**/<id>.jpg|png`, ignored by git), compares edge maps with a 3 px tolerance and the masks,
   writes `side.png`, `overlay.png` (ours red, reference blue, both black) and `diff.png` to `web/.diff/<id>/`.
   Over 8 % = the QA agent opens the overlay and explains or fixes. Not a pass mark. No reference = prints
   "no reference" and exits 0.
3. **Our own drift** — Playwright `toHaveScreenshot` baselines with invented data (`e2e/__screenshots__/`).

`<id>.gaps.md` next to a spec lists the elements drawn as `stub` (inert, shown only with `VITE_REPLICA=1`).

## W10b results (2026-11-18, `npm run e2e:replica`, after W-D4b)

Gate 1 now also compares `color` / `backgroundColor` / `borderColor` **exactly** (computed rgb vs the catalogue's
hex); the only allowed mapping is the swap table `SWAP` in `tools/metrics.ts` (#714b67 / #52374b / #f1edf0 ->
Mosaid Indigo tokens). Every spec has colour keys. Spec field `chrome`: selectors of the chrome regions
(navbar, control panel, list header, menu / dialog box, statusbar); masks never hide them.

Gate 2 prints two numbers: **chrome** (only pixels inside the chrome regions, the number that must be <= 8 %)
and **whole screen**. Over 8 % = every remaining difference is a line in the screen's `.gaps.md`.

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| G-01-home-grid | pass | 9.8 % | 10.3 % | (a) company background image, (d) our icons, (b) systray |
| V-00-menu-commandes | pass | 6.3 % | 6.2 % | — |
| V-00-menu-configuration-open | pass | 5.2 % | 5.2 % | — |
| V-01-actions-menu-open | pass | 7.9 % | 7.8 % | — |
| V-01-devis-list | pass | 7.4 % | 7.0 % | — |
| V-01-optional-columns | pass | 16.9 % | 16.8 % | V-01 gaps: 17 vs 8 columns (c) |
| V-01-search-dropdown | pass | 20.5 % | 20.3 % | V-01 gaps: panel entries (c) |
| V-01-search-favoris-save | pass | 19.9 % | 19.8 % | V-01 gaps: reference has the date filter expanded (c) |
| V-01-selection-bar | pass | 7.2 % | 7.1 % | — |
| V-03-form-cancelled-state | pass | 17.6 % | 40.5 % | V-03 gaps: cancelled ORDER vs cancelled quote (smart button, Mettre en devis, pager 60 / 80, title) |
| V-03-form-confirmed-top | pass | 12.4 % | 37.0 % | V-03 gaps: smart button, Créer une facture, bookmark, title |
| V-03-form-devis-state | pass | 9.2 % | 22.2 % | V-03 gaps: draft number, bookmark, systray |
| V-04-form-new-devis | pass | 9.9 % | 33.7 % | V-03 gaps: systray, bookmark, stub buttons |

Before W10b (colours ignored, no chrome split): G-01 85.4 %, forms 35–50 %, menus 17–25 %.
The QA pass (a different agent) opens every `side.png` / `overlay.png` and files each difference as a defect or
an accepted reason (a)–(f).

## W10c results (2026-11-18, `npm run e2e:replica` after the W10c fixes and the API merge at 33dee23)

Gate 1: all 13 specs pass (V-01-search-dropdown gains the open toggle fill; V-01-selection-bar unchanged at 149
wide with the bold count and border). Gate 2 adds `artMasks` (selector + inset): the inside of our own artwork is
ignored even inside chrome, its outline still compared (G-01 tile icons, reason (d)).

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| G-01-home-grid | pass | 10.4 % | 11.2 % | G-01 gaps: company background image (a), systray (b)/(c), captions on the image; icon interiors masked (d) |
| V-00-menu-commandes | pass | 6.8 % | 6.7 % | — |
| V-00-menu-configuration-open | pass | 5.8 % | 5.8 % | — |
| V-01-actions-menu-open | pass | 9.0 % | 9.0 % | Numéro column 110 wide (DV- number, (a)): every list column after it moves 37 px |
| V-01-devis-list | pass | 9.6 % | 8.9 % | Numéro column 110 wide (DV- number, (a)): every list column after it moves 37 px |
| V-01-optional-columns | pass | 18.4 % | 18.3 % | V-01 gaps: 17 vs 8 columns (c); Numéro column 110 wide (DV- number, (a)): every list column after it moves 37 px |
| V-01-search-dropdown | pass | 21.0 % | 20.9 % | V-01 gaps: panel entries (c) |
| V-01-search-favoris-save | pass | 20.3 % | 20.2 % | V-01 gaps: reference has the date filter expanded (c) |
| V-01-selection-bar | pass | 9.0 % | 8.9 % | Numéro column 110 wide (DV- number, (a)): every list column after it moves 37 px |
| V-03-form-cancelled-state | pass | 17.9 % | 40.4 % | V-03 gaps: cancelled ORDER vs cancelled quote |
| V-03-form-confirmed-top | pass | 12.7 % | 37.1 % | V-03 gaps: smart button, Créer une facture, bookmark, number DV- vs S0 |
| V-03-form-devis-state | pass | 9.2 % | 22.3 % | V-03 gaps: draft title Nouveau, bookmark, systray |
| V-04-form-new-devis | pass | 9.9 % | 32.7 % | V-03 gaps: systray, bookmark, stub buttons, no gear on an unsaved quote |

## W12–W14 results (2026-11-18, `npm run e2e:replica`: 46 tests, all pass)

New spec setup keys: `setup.clock` (fixed browser time: relative dates, today) and `setup.scrollTo`
(`{ selector, y }`: the page is scrolled so the element's top is at y, for references taken scrolled).

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-01-devis-kanban | pass | 7.5 % | 7.1 % | — (V-01-devis-kanban.gaps.md) |
| V-01-devis-calendar | pass | 12.2 % | 7.9 % (was 27.3) | after F1 (equal week rows, cells never grow, day number 12 px under the row top) the grid matches; chrome = toolbar notice "Pas appliqué … Mes devis" until op (b) is wired (c), chevrons (d), systray |
| V-01-devis-pivot | pass | 11.0 % | 14.7 % | V-01-devis-views.gaps.md: systray, Tout déplier icon (d); one month of invented data (a) |
| V-01-devis-graph | pass | 8.7 % | 8.7 % | systray (V-01 list gaps); bars of 5 invented customers vs 60 (masked, (a)) |
| V-01-devis-activity | pass | 24.7 % | 22.7 % | V-01-devis-views.gaps.md: six company types vs nine (three are other products', (b)): every header column moves |
| V-03-form-chatter | pass | 12.5 % | 10.7 % | V-03-chatter.gaps.md + V-03-form.gaps.md: systray, smart button, bookmark, pager 1 / 80 in the control panel |
| V-03-chatter-note | pass | 11.4 % | 9.8 % (was 29.6) | after F2 (one box, icon row inside) the composer matches; chrome = as V-03-form-chatter (systray, smart button, bookmark, pager) |
| V-03-chatter-followers | pass | 14.1 % | 14.7 % | as V-03-form-chatter; follower rows (a), pencil stub |
| V-03-dialog-planifier-activite | pass | 6.4 % (was 23.5) | 16.5 % (was 28.0) | after F3 (header 57, rows 37 apart, bottom line on hover / focus only, note 178, footer p 15.5); whole screen: page behind the backdrop, Assigné à without avatar (d), selected text of the reference's type field (a) |

Fix pass after the Fable verdict (2026-11-18, F1-F4): numbers above re-run with `npm run e2e:replica`; F1-F3 values
read from the JPEGs are marked `provisional` in `odoo-metrics.css` (the styles test allows exactly that list).

Earlier screens unchanged (G-01 10.4 %, V-00 menus 6.8 / 5.8 %, V-01 list 9.6 %, V-03 / V-04 forms 9.2–17.9 % chrome).

## 0057 wiring (2026-11-18, `npm run e2e:replica`: 46 tests, all pass)

List Activités column and kanban clock drawn from `activityState` (no stub); calendar / pivot / graph send the
list's filters and text search (no "Pas appliqué" notice for them). Gate 1: every spec passes (the kanban clock
keeps the measured #017e84 for "none").

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-01-devis-list | pass | 9.6 % | 8.9 % | unchanged; V-01-devis-list.gaps.md (Vendeur, Numéro width, systray) |
| V-01-devis-kanban | pass | 7.5 % | 7.1 % | — |
| V-01-devis-calendar | pass | 10.0 % (was 12.2) | 6.8 % (was 7.9) | notice gone; systray, chevrons (d), the reference's hover tooltip / cursor / drag marker (a) |
| V-01-devis-pivot | pass | 11.0 % | 14.7 % | unchanged (the gate state has no text search); as above |
| V-01-devis-graph | pass | 8.7 % | 8.7 % | unchanged; as above |
Measured in the catalogue but **not gated** (read from the JPEGs only, noted in `odoo-metrics.css`): chatter thread
rows, composer box, followers dropdown, activity dialog fields, calendar today circle, kanban pill corners
(metrics file says 800, JPEG square). Cataloguer to measure.

## V4 Commandes / Clients (2026-11-18, `npm run e2e:replica`: 52 tests, all pass)

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-05-commandes-list | pass | 8.5 % | 8.2 % | V-05-commandes.gaps.md: systray (b), Numéro 110 vs 73 (a) |
| V-05-form-order-invoiced | pass | 9.8 % | 22.3 % | V-05-commandes.gaps.md: systray, bookmark (b), pager 1 / 1, own smart-button icons (d); whole: address (a), line columns / tooltip (c) |
| V-07-clients-kanban | pass | 12.4 % | 11.2 % | V-07-clients.gaps.md: "Factures clients" facet (c: customers only), systray (b), cursor (a), own icons (d) |
| V-06 / V-21 Équipes commerciales | stub | — | — | V-06-equipes.gaps.md: no sales team in the database (Fable data plan first) |

Earlier screens unchanged (same numbers as the 0057 wiring run).

## Verdict V4 Brief B + W12–W14 polish (2026-11-18, `npm run e2e:replica`: 52 tests, all pass)

Wired: order form Aperçu (PDF kind order) / Annuler / gear **Clôturer** (status "Clôturée"), Livré / Facturé from
the `…LineQty` fields; Commandes calendar on `orders.calendar`; graph / pivot send open + closed when no status is
picked (addendum A3); customer form on `customers.get` (Checker line, smart buttons Ventes / Factures), Nouveau
live without a picture; Clients clock + counters; Équipes commerciales absent from the pilot menu. Polish values
read from the JPEGs are `provisional` in `odoo-metrics.css` (styles test lists them). Gate 1: every spec passes.

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-05-commandes-list | pass | 8.5 % | 8.2 % | unchanged (calendar button now live, same drawing); V-05-commandes.gaps.md: systray (b), Numéro 110 vs 73 (a) |
| V-05-form-order-invoiced | pass | 9.8 % | 22.3 % | unchanged (Aperçu / Annuler were drawn as stubs before); systray, bookmark (b), pager 1 / 1, own smart-button icons (d); whole: address (a), line columns / tooltip (c) |
| V-07-clients-kanban | pass | 12.4 % | 11.2 % | unchanged (cards are masked data); "Factures clients" facet (c), systray (b), cursor (a), own icons (d) |
| V-03-chatter-followers | pass | 12.1 % (was 14.1) | 13.0 % (was 14.7) | rows 48 apart, count raised; rest as V-03-form-chatter (systray, smart button, bookmark, pager), invented followers (a) |
| V-03-dialog-planifier-activite | pass | 6.4 % | 16.4 % (was 16.5) | close X larger; whole: page behind the backdrop, Assigné à without avatar (d), selected text (a) |
| V-01-devis-calendar | pass | 10.0 % | 6.8 % | unchanged (mini-month today mark is a few pixels; the week number box was already drawn, #f2f2f2 as measured); systray, chevrons (d), tooltip / cursor (a) |
| V-01-devis-activity | pass | 24.7 % | 22.7 % | unchanged (bold "+", filled sliders are a few pixels); six activity types vs nine (b) |

Every other screen unchanged (same numbers as the V4 run). Not gated (no reference screenshot): order cancel /
Clôturer dialogs, the Commandes calendar, the customer create form (same widgets as gated screens).


## Plan 4b Brief W — lock as Odoo, V-20 Paramètres, trial screens (2026-11-18, `npm run e2e:replica`: 64 tests, all pass)

Order form: Verrouiller / Déverrouiller in the header (no dialog), the "Verrouillé" pill (provisional, not captured),
gear "Clôturer" gone. The gates run with the setting off (as the reference account), so the order screens do not move.
V-20 Paramètres built from the catalogue: one live tick (Verrouiller les ventes confirmées, `company.edit`); every
other box a stub of the replica build. Trial strip / lock page / `/abonnement`: Mosaid layer, no reference (not gated;
the gates run with plan.status = active, so no strip).

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-20-parametres (new) | pass | 6.2 % | 3.8 % | — (V-20-parametres.gaps.md: sidebar icons (d) masked, systray (b)) |
| V-05-commandes-list | pass | 8.5 % | 8.2 % | unchanged; systray (b), Numéro 110 vs 73 (a) |
| V-05-form-order-invoiced | pass | 9.8 % | 22.3 % | unchanged (no lock button with the setting off); systray, bookmark (b), pager 1 / 1, own smart-button icons (d); whole: address (a), line columns / tooltip (c) |
| V-03-form-confirmed-top | pass | 12.7 % | 36.8 % | unchanged; V-03 gaps |
| V-03-form-cancelled-state | pass | 17.9 % | 40.1 % | unchanged; V-03 gaps |

Every other screen unchanged. Not gated: the locked order (lock states never captured), the trial strip, the lock
page, `/abonnement` (no reference: J02 not captured).

## V6 Produits (2026-11-18, `npm run e2e:replica`: 62 tests, all pass)

Built: Produits kanban (default) / list, Variantes de produit list / kanban (one item = one variant), product form
(label above the name, star stub, photo box, check row stubs, five tabs: Informations générales and Inventaire live,
the rest stubs; smart buttons + Plus menu stubs). Coût only with `costs.view`. Values read from the JPEGs are
`provisional` in `odoo-metrics.css` (styles test lists them). Gate 1: every spec passes.

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-10-produits-kanban | pass | 12.4 % | 6.1 % | V-10-produits.gaps.md: "Peut être vendu" facet (c), systray (b), own view icons (d), cursor (a) |
| V-10-produits-list | pass | 7.5 % | 7.4 % | — |
| V-11-produit-form | pass | 9.8 % | 15.4 % | smart buttons without counts, own icons (c, d), "FR" badge, systray, bookmark (b); whole: help texts / tooltips / stub values (c) |
| V-11-produit-form-plus-menu | pass | 12.2 % | 13.9 % | as V-11-produit-form; menu items without counts (c) |
| V-12-variantes-list | pass | 8.3 % | 8.1 % | facet (c), systray (b), own view icons (d) |

Every other screen unchanged.

## V5 À facturer (2026-11-18, `npm run e2e:replica`: 96 tests, all pass)

Built: Commandes à facturer (V-08: `to_invoice` sent without a facet, no Nouveau, the reference's view order), the
"Créer les factures" dialog (R-A1: Facture normale live, the two Acompte options disabled with "Bientôt"; one
clientEventId per order made when the dialog opens and reused on retry), the customer invoice form (C-11: Confirmer /
Aperçu / Annuler on a draft, `not_live` and `check_required` dialogs, ribbon / Montant dû / payment lines only when the
server sends them), Ventes incitatives (V-09: always empty, the help box), Bons de livraison à facturer (Mosaid, not
gated). The gates' company has invoicing live, as the reference account. Gaps: `V-08-a-facturer.gaps.md`.

| Screen | Gate 1 | Gate 2 chrome | Gate 2 whole | Over 8 % explained by |
|---|---|---|---|---|
| V-08-commandes-a-facturer-list (new) | pass | 7.5 % | 7.0 % | — (Vendeur column (c), Numéro 110 (a), systray (b)) |
| R-A1-creer-facture-dialog (new) | pass | 3.6 % | 6.9 % | — |
| C-11-invoice-draft-top (new) | pass | 15.8 % | 34.0 % | navbar of the Comptabilité app vs Ventes (c), breadcrumb "Facture brouillon F-…" vs "Brouillon" (a), bookmark / systray (b); whole: field values and the reference's taller field rows (amount in words, address) (a)/(c), lines tab further down |
| V-09-vente-incitative-empty-state (new) | pass | 6.4 % | 13.4 % | whole: faded sample rows behind the reference's box (c), our illustration (d) |

Every other screen unchanged (V-20 6.2 % with the company's invoicing switch on; the tick is read-only).

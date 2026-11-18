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

## W10 results (2026-11-18, `npm run e2e:replica`)

Gate 1: all 9 specs pass (V-01-devis-list, G-01-home-grid, V-00-menu-commandes, V-00-menu-configuration,
V-01-search-dropdown, V-01-search-favoris-save, V-01-selection-bar, V-01-optional-columns, V-01-actions-menu).
Not specced: **V-01-search-date-expanded** — the quotes op has no date filter in its enum (contract), so
there is no date filter to expand. Each spec's `source` lists the numbers left out and why.

Gate 2 (edges, help only; architect sets the level): G-01 85.4 %, V-00 commandes 18.3 %, V-00 configuration
19.5 %, V-01 actions menu 16.7 %, V-01 list 11.1 %, optional columns 25.3 %, search dropdown 20.6 %,
favoris save 23.6 %, selection bar 18.9 %. Explained by design, not by geometry (gate 1 holds):
- **Data**: invented rows vs the company's rows (text, amounts, avatars); only V-01-devis-list masks the
  list body, the menu screens cannot (the menus lie over the rows).
- **Mosaid hues and layer**: dark navbar (Mosaid nav colour) vs white; status shape inside each badge;
  our own icons (no icon of the reference is copied).
- **Dropped / not in the database**: systray Présences, upgrade, VoIP, Studio (dropped); Vendeur column
  and avatar, activity clocks (W12), the 32 other app tiles and the company background image on the home
  grid (one built app today — hence G-01's 85 %).
- **Fewer entries**: menus and the search panel list only what the database backs (e.g. 5 quote states,
  no date filter, no "Vendeur" group).

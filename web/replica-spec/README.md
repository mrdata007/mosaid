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

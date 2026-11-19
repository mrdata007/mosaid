# landing/ — public site for mosaid.ma

Static site, no build step: `index.html`, `styles.css`, `main.js` (+ `demo.html`, `legal.html`, `main-lite.js`).
The web app lives at `app.mosaid.ma`; this folder is only the marketing page.

- **Layout** modelled on rillet.com (section order, grid, type scale, nav / footer pattern, scroll and hover behaviour).
  **Content is ours**: French copy taken from `PROJECT.md` and `docs/superpowers/plans/*`, Mosaid logo (`brand/logo/`),
  icons and pictures drawn in SVG / CSS, demo figures labelled "Données fictives". No Rillet text, image, font or code.
- **Fonts**: Outfit and IBM Plex Sans / Plex Sans Arabic, SIL OFL 1.1, self-hosted from `@fontsource` (licences in `fonts/`).
  The Arabic font only downloads when Arabic text is on the page (`unicode-range`).
- **Arabic page**: `ar.html` (`lang="ar" dir="rtl"`), written for Moroccan business readers in Arabic with Moroccan
  administrative terms (المقاولة، الزبناء، الأوراش، الصفقات العمومية، الضمان المؤقت، الاقتطاع الضامن…), not a word-for-word
  translation; reviewed by a second agent. Amounts are wrapped in `<bdi dir="ltr">` so "48 120" never flips to "120 48".
  Arabic font: Plex Sans Arabic regular + bold only (other weights map to them). `demo.html` and `legal.html` are French only.
  Both pages link to each other (footer FR / العربية, `hreflang`). `?dir=rtl` still mirrors the French page for a layout check.
- **Demo form**: sends nothing. It opens the visitor's mail app (`mailto:`) with the message filled in.
  Address: `DEMO_EMAIL` in `main.js` and the `action` in `demo.html` (`contact@mosaid.ma`).
- **No tracking**: no cookie, no analytics, no request to another host.

## Run locally

```
node landing/tools/serve.mjs 4322      # gzip + cache headers like production, http://127.0.0.1:4322
```

## Tools (screenshots only, output in git-ignored `landing/.ref/`)

| Script | What it does |
|---|---|
| `tools/shots.mjs <url> <prefix> [desktop\|phone]` | one screenshot per screen + full page |
| `tools/sections.mjs <url> <prefix> [desktop\|phone] [single\|wide]` | one screenshot per section |
| `tools/sheet.mjs <out.png> <cols> <width> label=img ...` | side-by-side / contact sheet |
| `tools/check.mjs <url> <outDir> [fr\|ar]` | menus, tabs, sliders, dialog, phone menu, RTL, basic accessibility |
| `tools/perf.mjs <url>` | rough phone load under slow-4G + 4x CPU |

They use Playwright from `web/node_modules` and the installed Chrome.

Lighthouse (in the npx cache, not a project dependency):

```
npx lighthouse@12 http://127.0.0.1:4322/ --form-factor=mobile --view
```

## Deploy (later, not done)

Copy `index.html ar.html demo.html legal.html styles.css main.js main-lite.js img/ fonts/` to the web root of `mosaid.ma`
(not `tools/`, `.ref/`, `README.md`). nginx: gzip on for html/css/js/svg; `Cache-Control: no-cache` on `.html`,
long cache on the rest (rename files when they change, or add `?v=` in the HTML).
